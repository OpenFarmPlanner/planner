"""API tests for the public crop library endpoints."""


from datetime import UTC, datetime, time, timedelta
from datetime import timezone as datetime_timezone
from decimal import Decimal
from uuid import uuid4

from django.db import connection, transaction
from django.test import override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient
from rest_framework.test import APITestCase as DRFAPITestCase

from accounts.consent import record_acceptance
from accounts.guest_demo import create_guest_demo_session
from accounts.models import AccountTrustProfile, DocumentConsent, PublicProfile
from accounts.trust import grant_established_trust, resolve_trust_level
from crops.models import CropSpecies, CropSpeciesTranslation, PlantFamily
from crops.permissions import grant_public_library_moderator_access
from crops.services import list_published_crops
from farm.models import (
    BatchOperation,
    Crop,
    CropCompanion,
    EntityRevision,
    PlantingPlan,
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropDiscussionComment,
    PublicCropDiscussionTopic,
    PublicCropRevision,
    PublicCropSpeciesRelinkRequest,
    PublicCropStatusEvent,
    PublicCropTradeName,
    PublicCropTranslation,
    SeedPackage,
)
from farm.services.crop_inheritance import get_general_crop
from farm.services.crop_library_usage import OperationTotal, build_crop_library_operations
from farm.services.demo_project import DEMO_PROJECT_DESCRIPTION, create_personal_demo_project
from farm.services.engagement_dashboard import build_engagement_dashboard
from farm.services.public_crops import (
    _apply_public_crop_update,
    build_public_crop_payload,
    build_public_crop_snapshot,
    ensure_general_public_crop,
    ensure_public_crop_revision,
    find_general_public_crop,
    get_public_required_field_gaps,
    has_pending_public_crop_update,
    is_project_crop_up_to_date,
    link_project_crop_to_public_reference,
    public_crop_update_changes,
    reinstate_removed_public_crop,
    relink_public_crop_species,
    restore_public_crop_version,
    update_public_crop_directly,
)
from farm.tests.api_base import User, reviewed_approval
from notifications.models import Notification

GROWTH_FIELD = 'growth_duration_pre_cultivation_days'


class PublicCropLibraryApiTest(DRFAPITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='library-user', email='library@example.com', password='testpass', is_active=True)
        self.project = Project.objects.create(name='Library Project', slug='library-project')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        # This test class exercises the pre-existing direct-edit/publish
        # behavior, not the new-trust-level moderation-queue routing (which
        # has its own dedicated tests) — grandfather the fixture user in.
        grant_established_trust(self.user)
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        self.species = CropSpecies.objects.create(name='Lettuce')
        self.crop = Crop.objects.create(
            name='Lettuce',
            variety='Bijella',
            crop_species=self.species,
            growth_duration_days=50,
            harvest_duration_days=20,
            notes='Project-local notes',
            project=self.project,
        )
        SeedPackage.objects.create(crop=self.crop, project=self.project, size_value='25.0', size_unit='g')

    def selection_fixture(self):
        species = CropSpecies.objects.create(name="Synthetic selection carrot")
        parent = PublicCrop.objects.create(
            name=species.name, crop_species=species, status="published"
        )
        varieties = [
            PublicCrop.objects.create(
                name=species.name,
                crop_species=species,
                variety=name,
                status="published",
                growth_duration_days=80,
            )
            for name in ("Nantaise 2", "Nantaise 2/Milan", "Rodelika")
        ]
        return parent, varieties

    def selection_import(self, parent, entries, **overrides):
        data = {
            "expected_project_id": self.project.pk,
            "decisions": [
                {"public_crop_id": entry.pk, "base_version": entry.version} for entry in entries
            ],
        }
        data.update(overrides)
        return self.client.post(
            f"/openfarmplanner/api/public-crops/{parent.pk}/import-selection/", data, format="json"
        )

    @staticmethod
    def batch_group(parent, *varieties):
        return {
            'parent_id': parent.pk,
            'decisions': [
                {'public_crop_id': entry.pk, 'base_version': entry.version}
                for entry in (parent, *varieties)
            ],
        }

    def batch_import(self, groups, *, request_id=None, project_id=None):
        return self.client.post('/openfarmplanner/api/public-crops/import-batch/', {
            'expected_project_id': project_id or self.project.pk,
            'request_id': str(request_id or uuid4()),
            'groups': groups,
        }, format='json')

    def test_dashboard_counts_successful_batches_and_undos_independently(self) -> None:
        parent, varieties = self.selection_fixture()
        other = Project.objects.create(name='Another farm', slug='another-farm')
        ProjectMembership.objects.create(user=self.user, project=other, role='admin')
        demo = Project.objects.create(
            name='Demo', slug='operation-demo', description=DEMO_PROJECT_DESCRIPTION,
        )
        ProjectMembership.objects.create(user=self.user, project=demo, role='admin')
        qa_member = User.objects.create_superuser('qa-admin', 'qa@example.test', 'testpass')
        qa = Project.objects.create(name='QA', slug='operation-qa')
        ProjectMembership.objects.create(user=qa_member, project=qa, role='admin')

        group = self.batch_group(parent, *varieties)
        first_id = uuid4()
        self.assertEqual(self.batch_import([group], request_id=first_id).status_code, 200)
        self.assertEqual(self.batch_import([group], request_id=first_id).status_code, 200)
        self.assertEqual(self.batch_import([group]).status_code, 200)  # Unchanged.
        for project in (other, demo, qa):
            user = qa_member if project == qa else self.user
            self.client.force_authenticate(user=user)
            self.client.defaults['HTTP_X_PROJECT_ID'] = str(project.pk)
            self.assertEqual(self.batch_import([group], project_id=project.pk).status_code, 200)
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.pk)
        standalone = PublicCrop.objects.create(name='Batch two', status='published')
        self.assertEqual(self.batch_import([self.batch_group(standalone)]).status_code, 200)

        now = timezone.now()
        excluded = build_engagement_dashboard(now).excluded_project_ids
        metrics = build_crop_library_operations(now, excluded_project_ids=excluded)
        self.assertEqual(metrics.bulk_imports, OperationTotal(3, 2))
        self.assertEqual(build_crop_library_operations(
            now, excluded_project_ids=set(),
        ).bulk_imports, OperationTotal(5, 4))

        first = BatchOperation.objects.get(request_id=first_id)
        endpoint = f'/openfarmplanner/api/history/batch/{first.pk}/revert/'
        self.assertEqual(self.client.post(endpoint).status_code, 200)
        self.assertEqual(self.client.post(endpoint).status_code, 409)
        first.refresh_from_db()
        undo = BatchOperation.objects.get(
            project=first.project, operation_type=BatchOperation.TYPE_REVERTED,
        )
        self.assertEqual(undo.completed_at, first.reverted_at)
        self.assertIsNotNone(undo.completed_at)
        now = timezone.now()
        metrics = build_crop_library_operations(now, excluded_project_ids=excluded)
        self.assertEqual(metrics.bulk_imports, OperationTotal(3, 2))
        self.assertEqual(metrics.import_undos, OperationTotal(1, 1))

        cutoff = datetime.combine(metrics.start_day, time.min, tzinfo=UTC)
        before_cutoff = cutoff - timedelta(microseconds=1)
        BatchOperation.objects.filter(pk=undo.pk).update(
            created_at=before_cutoff, completed_at=cutoff,
        )
        BatchOperation.objects.filter(pk=first.pk).update(
            created_at=before_cutoff, completed_at=cutoff,
        )
        self.assertEqual(build_crop_library_operations(
            now, excluded_project_ids=excluded,
        ).bulk_imports, OperationTotal(3, 2))
        BatchOperation.objects.filter(pk=first.pk).update(completed_at=before_cutoff)
        metrics = build_crop_library_operations(now, excluded_project_ids=excluded)
        self.assertEqual(metrics.bulk_imports, OperationTotal(2, 2))
        self.assertEqual(metrics.import_undos, OperationTotal(1, 1))

        BatchOperation.objects.filter(pk=undo.pk).update(completed_at=None)
        self.assertEqual(build_crop_library_operations(
            now, excluded_project_ids=excluded,
        ).import_undos, OperationTotal(0, 0))
        BatchOperation.objects.filter(pk=undo.pk).update(created_at=cutoff)
        self.assertEqual(build_crop_library_operations(
            now, excluded_project_ids=excluded,
        ).import_undos, OperationTotal(1, 1))

    def test_dashboard_counts_a_multi_item_selection_once_after_rollback_and_retry(self) -> None:
        parent, varieties = self.selection_fixture()
        entries = [parent, *varieties]
        with transaction.atomic():
            self.assertEqual(self.selection_import(parent, entries).status_code, 200)
            transaction.set_rollback(True)

        metrics = build_crop_library_operations(timezone.now(), excluded_project_ids=set())
        self.assertEqual(metrics.bulk_imports, OperationTotal(0, 0))
        self.assertEqual(self.selection_import(parent, entries).status_code, 200)
        self.assertEqual(self.selection_import(parent, entries).status_code, 200)
        metrics = build_crop_library_operations(timezone.now(), excluded_project_ids=set())
        self.assertEqual(metrics.bulk_imports, OperationTotal(1, 1))
        self.assertIsNotNone(metrics.coverage_started_at)

    def test_batch_import_groups_creates_links_and_selective_undo(self):
        parent, varieties = self.selection_fixture()
        linked = PublicCrop.objects.create(name='Already linked crop', status='published')
        prior = Crop.objects.create(
            name=linked.name, project=self.project, source_public_crop=linked,
            source_public_version=linked.version,
        )
        existing = PublicCrop.objects.create(
            name='Batch match', growth_duration_days=50, status='published',
        )
        local = Crop.objects.create(
            name=existing.name, project=self.project, growth_duration_days=75,
        )
        comparison = self.batch_group(existing)
        comparison['decisions'][0].update({
            'target_id': local.pk, 'expected_updated_at': local.updated_at.isoformat(),
            'pin_fields': ['growth_duration_pre_cultivation_days'],
        })
        groups = [self.batch_group(parent, *varieties), comparison, self.batch_group(linked)]
        request_id = uuid4()
        response = self.batch_import(groups, request_id=request_id)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(
            [
                [entry['operation'] for entry in group['entries']]
                for group in response.data['groups']
            ],
            [['created'] * 4, ['linked'], ['unchanged']],
        )
        local.refresh_from_db()
        self.assertEqual(local.source_public_crop_id, existing.pk)
        self.assertEqual(local.growth_duration_days, 75)
        self.assertIn('growth_duration_pre_cultivation_days', local.library_pinned_fields)
        existing.refresh_from_db()
        self.assertEqual(existing.growth_duration_days, 50)
        batch = BatchOperation.objects.get(project=self.project, request_id=request_id)
        self.assertEqual(batch.context['created_count'], 4)
        self.assertEqual(batch.context['updated_count'], 1)
        self.assertEqual(batch.context['skipped_count'], 1)
        revisions = batch.revisions.filter(entity_type='crop')
        self.assertEqual(revisions.count(), 5)
        self.assertEqual(set(revisions.values_list('actor_account_id', flat=True)), {self.user.pk})
        second = self.batch_import(groups, request_id=request_id)
        self.assertEqual(second.data, response.data)
        self.assertEqual(batch.revisions.filter(entity_type='crop').count(), 5)

        later = Crop.objects.create(project=self.project, name='Unrelated later crop')
        undo = self.client.post(f'/openfarmplanner/api/history/batch/{batch.pk}/revert/')
        self.assertEqual(undo.status_code, 200, undo.data)
        self.assertFalse(
            Crop.objects.filter(
                project=self.project, crop_species_id=parent.crop_species_id,
            ).exists()
        )
        self.assertEqual(Crop.objects.filter(pk__in=[later.pk, prior.pk]).count(), 2)
        local.refresh_from_db()
        self.assertIsNone(local.source_public_crop_id)
        self.assertEqual(local.growth_duration_days, 75)

    def test_batch_import_rolls_back_one_family_and_retry_keeps_successes(self):
        parent, varieties = self.selection_fixture()
        ready = PublicCrop.objects.create(name='Batch success', status='published')
        failing = self.batch_group(parent, varieties[0])
        failing['decisions'][1]['base_version'] += 1
        payload = [self.batch_group(ready), failing]
        request_id = uuid4()
        response = self.batch_import(payload, request_id=request_id)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['groups'][0]['entries'][0]['operation'], 'created')
        self.assertEqual(response.data['groups'][1]['error_code'], 'stale_public_crop_version')
        self.assertFalse(
            Crop.objects.filter(
                project=self.project, crop_species_id=parent.crop_species_id,
            ).exists()
        )
        self.assertEqual(self.batch_import(payload, request_id=request_id).data, response.data)
        retry = self.batch_import([self.batch_group(parent, varieties[0])])
        self.assertEqual(retry.status_code, 200, retry.data)
        self.assertEqual(
            [entry['operation'] for entry in retry.data['groups'][0]['entries']],
            ['created', 'created'],
        )
        self.assertEqual(
            Crop.objects.filter(project=self.project, source_public_crop=ready).count(), 1,
        )
        self.assertEqual(BatchOperation.objects.filter(project=self.project).count(), 2)

    def test_batch_import_requires_a_decision_for_existing_crop(self):
        parent, varieties = self.selection_fixture()
        local = Crop.objects.create(project=self.project, name=parent.name, notes='Local crop')
        result = self.batch_import([self.batch_group(parent, varieties[0])])
        self.assertEqual(result.data['groups'][0]['error_code'], 'existing_crop_requires_link')
        local.refresh_from_db()
        self.assertIsNone(local.source_public_crop_id)
        self.assertEqual(local.notes, 'Local crop')
        self.assertFalse(
            Crop.objects.filter(project=self.project, source_public_crop=varieties[0])
        )
        self.assertFalse(BatchOperation.objects.get(project=self.project).revisions.exists())

    def test_batch_import_receipt_keeps_the_confirmed_project_and_selection(self):
        parent, varieties = self.selection_fixture()
        group = self.batch_group(parent)
        request_id = uuid4()
        mismatch = self.batch_import(
            [group], request_id=request_id, project_id=self.project.pk + 1,
        )
        self.assertEqual(mismatch.status_code, 409, mismatch.data)
        self.assertEqual(mismatch.data['code'], 'public_crop_import_project_changed')
        self.assertFalse(BatchOperation.objects.filter(project=self.project).exists())
        first = self.batch_import([group], request_id=request_id)
        self.assertEqual(first.status_code, 200, first.data)
        changed = self.batch_import([self.batch_group(parent, varieties[0])], request_id=request_id)
        self.assertEqual(changed.status_code, 409, changed.data)
        self.assertFalse(
            Crop.objects.filter(project=self.project, source_public_crop=varieties[0])
        )

    def test_selection_import_all_subset_parent_only_and_repeat(self):
        parent, varieties = self.selection_fixture()
        for selected in ([], varieties[:1], varieties):
            with self.subTest(selected=len(selected)):
                response = self.selection_import(parent, [parent, *selected])
                self.assertEqual(response.status_code, 200, response.data)
                self.assertEqual(len(response.data["entries"]), len(selected) + 1)
                local = Crop.objects.get(project=self.project, source_public_crop=parent)
                before = local.updated_at
                repeat = self.selection_import(parent, [parent, *selected])
                self.assertEqual(repeat.status_code, 200, repeat.data)
                self.assertTrue(
                    all(row["operation"] == "unchanged" for row in repeat.data["entries"])
                )
                local.refresh_from_db()
                self.assertEqual(local.updated_at, before)
                self.assertEqual(
                    Crop.objects.filter(
                        project=self.project, crop_species=parent.crop_species
                    ).count(),
                    len(selected) + 1,
                )
        self.assertEqual(
            Crop.objects.filter(project=self.project, source_public_crop__in=varieties).count(), 3
        )
        crops = Crop.objects.filter(project=self.project, crop_species=parent.crop_species)
        revisions = EntityRevision.objects.filter(
            project=self.project, entity_type='crop', object_id__in=crops.values('pk'),
        )
        self.assertEqual(set(revisions.values_list('actor_account_id', flat=True)), {self.user.pk})

    def test_selection_import_rolls_back_every_row_and_history_on_last_failure(self):
        parent, varieties = self.selection_fixture()
        existing = Crop.objects.create(
            project=self.project,
            name=parent.name,
            variety=varieties[-1].variety,
            crop_species=parent.crop_species,
        )
        before = list(Crop.objects.filter(project=self.project).values())
        history = list(EntityRevision.objects.filter(project=self.project).values())
        for _ in range(2):
            response = self.selection_import(parent, [parent, *varieties])
            self.assertEqual(response.status_code, 409, response.data)
            self.assertEqual(response.data["code"], "existing_crop_requires_link")
            self.assertEqual(list(Crop.objects.filter(project=self.project).values()), before)
            self.assertEqual(
                list(EntityRevision.objects.filter(project=self.project).values()), history
            )
        existing.delete()
        self.assertEqual(self.selection_import(parent, [parent, *varieties]).status_code, 200)

    def test_selection_import_rejects_unrelated_duplicate_hidden_and_stale_entries(self):
        parent, varieties = self.selection_fixture()
        unrelated = PublicCrop.objects.create(name="Other selection", status="published")
        for selected in ([parent, varieties[0], varieties[0]], [parent, unrelated], [varieties[0]]):
            response = self.selection_import(parent, selected)
            self.assertIn(response.status_code, (400, 409), response.data)
            self.assertFalse(
                Crop.objects.filter(project=self.project, crop_species=parent.crop_species).exists()
            )
        varieties[-1].version += 1
        varieties[-1].save(update_fields=["version"])
        varieties[-1].version -= 1
        response = self.selection_import(parent, [parent, *varieties])
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(response.data["code"], "stale_public_crop_version")
        self.assertFalse(
            Crop.objects.filter(project=self.project, crop_species=parent.crop_species).exists()
        )
        varieties[-1].status = "withdrawn"
        varieties[-1].save(update_fields=["status"])
        self.assertEqual(self.selection_import(parent, [parent, *varieties]).status_code, 409)

    def test_selection_import_preserves_existing_ids_plans_private_pins_and_inheritance(self):
        from datetime import date

        from farm.models import PlantingPlan

        parent, varieties = self.selection_fixture()
        general = Crop.objects.create(
            project=self.project,
            name=parent.name,
            growth_duration_days=99,
            notes="Private general notes",
        )
        local = Crop.objects.create(
            project=self.project,
            name=parent.name,
            variety=varieties[0].variety,
            notes="Private variety notes",
        )
        plan = PlantingPlan.objects.create(
            project=self.project,
            crop=local,
            planting_date=date(2026, 5, 1),
            quantity=8,
            cultivation_type="direct_sowing",
            created_by=self.user,
        )
        decisions = [
            dict(public_crop_id=entry.pk, base_version=entry.version)
            for entry in [parent, *varieties]
        ]
        for entry, target in [(parent, general), (varieties[0], local)]:
            decisions[[parent, *varieties].index(entry)].update(
                target_id=target.pk,
                expected_updated_at=target.updated_at.isoformat(),
                pull_fields=[],
                pin_fields=["notes"],
                link_to_library=True,
            )
        response = self.selection_import(parent, [], decisions=decisions)
        self.assertEqual(response.status_code, 200, response.data)
        general.refresh_from_db()
        local.refresh_from_db()
        plan.refresh_from_db()
        self.assertEqual(plan.crop_id, local.pk)
        self.assertEqual(general.source_public_crop_id, parent.pk)
        self.assertEqual(local.source_public_crop_id, varieties[0].pk)
        self.assertEqual(local.crop_species_id, parent.crop_species_id)
        self.assertEqual(local.notes, "Private variety notes")
        self.assertEqual(general.notes, "Private general notes")
        self.assertIsNone(local.growth_duration_days)
        self.assertEqual(get_general_crop(local).pk, general.pk)
        self.assertEqual(general.growth_duration_days, 99)
        self.assertEqual(local.library_pinned_fields, ["notes"])
        repeated = self.selection_import(parent, [], decisions=decisions)
        self.assertEqual(repeated.status_code, 200, repeated.data)
        self.assertTrue(all(row['operation'] == 'unchanged' for row in repeated.data['entries']))

    def test_selection_import_rejects_changed_local_snapshot_and_foreign_project_target(self):
        parent, varieties = self.selection_fixture()
        other = Project.objects.create(
            name="Other selection project", slug="other-selection-project"
        )
        target = Crop.objects.create(
            project=other, name=parent.name, crop_species=parent.crop_species
        )
        decision = dict(
            public_crop_id=parent.pk,
            base_version=parent.version,
            target_id=target.pk,
            expected_updated_at=target.updated_at.isoformat(),
        )
        for target_id, timestamp in [
            (target.pk, target.updated_at.isoformat()),
            (self.crop.pk, "stale"),
        ]:
            decision.update(target_id=target_id, expected_updated_at=timestamp)
            response = self.selection_import(parent, [], decisions=[decision])
            self.assertEqual(response.status_code, 409, response.data)
        response = self.selection_import(parent, [parent], expected_project_id=other.pk)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["code"], "public_crop_import_project_changed")
        self.assertFalse(
            Crop.objects.filter(project=self.project, crop_species=parent.crop_species).exists()
        )

    def test_selection_import_never_updates_an_already_linked_parent(self):
        parent, varieties = self.selection_fixture()
        self.assertEqual(self.selection_import(parent, [parent, varieties[0]]).status_code, 200)
        local = Crop.objects.get(project=self.project, source_public_crop=parent)
        local.notes = "Private changed parent"
        local.save()
        before = local.updated_at
        parent.version += 1
        parent.save(update_fields=["version"])
        result = self.selection_import(parent, [parent, *varieties])
        self.assertEqual(result.status_code, 200, result.data)
        local.refresh_from_db()
        self.assertEqual(local.notes, "Private changed parent")
        self.assertEqual(local.updated_at, before)
        self.assertEqual(
            Crop.objects.filter(project=self.project, source_public_crop=parent).count(), 1
        )

    def test_selection_import_validates_shapes_and_forbids_unconsented_or_moderated_sharing(self):
        parent, varieties = self.selection_fixture()
        target = Crop.objects.create(
            project=self.project,
            name=parent.name,
            crop_species=parent.crop_species,
            notes="Never shared implicitly",
        )
        decision = dict(
            public_crop_id=parent.pk,
            base_version=parent.version,
            target_id=target.pk,
            expected_updated_at=target.updated_at.isoformat(),
            push_fields=["notes"],
        )
        result = self.selection_import(parent, [], decisions=[decision])
        self.assertEqual(result.status_code, 400, result.data)
        self.assertEqual(result.data["code"], "public_library_terms_required")
        for changes in [
            dict(target_id=None),
            dict(expected_updated_at=""),
            dict(base_version=True),
            dict(push_fields="notes"),
        ]:
            result = self.selection_import(parent, [], decisions=[{**decision, **changes}])
            self.assertEqual(result.status_code, 400, result.data)
        parent.refresh_from_db()
        target.refresh_from_db()
        self.assertEqual(parent.notes, "")
        self.assertIsNone(target.source_public_crop_id)

    def test_selection_sharing_and_consent_roll_back_with_a_later_conflict(self):
        from accounts.consent import has_accepted_current

        parent, varieties = self.selection_fixture()
        target = Crop.objects.create(
            project=self.project,
            name=parent.name,
            crop_species=parent.crop_species,
            notes="Explicit shared note",
        )
        blocker = Crop.objects.create(
            project=self.project,
            name=parent.name,
            crop_species=parent.crop_species,
            variety=varieties[-1].variety,
        )
        decisions = [
            dict(public_crop_id=entry.pk, base_version=entry.version)
            for entry in [parent, *varieties]
        ]
        decisions[0].update(
            target_id=target.pk,
            expected_updated_at=target.updated_at.isoformat(),
            push_fields=["notes"],
            pull_fields=[],
            link_to_library=True,
        )
        for _ in range(2):
            result = self.selection_import(
                parent, [], decisions=decisions, accepted_public_library_terms=True
            )
            self.assertEqual(result.status_code, 409, result.data)
            parent.refresh_from_db()
            target.refresh_from_db()
            self.assertEqual(parent.notes, "")
            self.assertIsNone(target.source_public_crop_id)
            self.assertFalse(
                has_accepted_current(self.user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)
            )
        blocker.delete()
        result = self.selection_import(
            parent, [], decisions=decisions, accepted_public_library_terms=True
        )
        self.assertEqual(result.status_code, 200, result.data)
        parent.refresh_from_db()
        target.refresh_from_db()
        self.assertEqual(parent.notes, "Explicit shared note")
        self.assertEqual(target.source_public_crop_id, parent.pk)
        self.assertTrue(has_accepted_current(self.user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY))

    def test_selection_import_disallows_api_tokens_and_new_account_sharing(self):
        from farm.models import ProjectApiToken

        parent, varieties = self.selection_fixture()
        _, token = ProjectApiToken.create_token(
            user=self.user, project=self.project, name="Selection token", scope="write"
        )
        client = APIClient()
        result = client.post(
            f"/openfarmplanner/api/public-crops/{parent.pk}/import-selection/",
            {"expected_project_id": self.project.pk, "decisions": []},
            format="json",
            HTTP_AUTHORIZATION=f"Bearer {token}",
        )
        self.assertEqual(result.status_code, 403, result.data)
        newcomer = User.objects.create_user(username="new-selection-user", is_active=True)
        ProjectMembership.objects.create(user=newcomer, project=self.project, role="admin")
        self.client.force_authenticate(user=newcomer)
        target = Crop.objects.create(
            project=self.project,
            name=parent.name,
            crop_species=parent.crop_species,
            notes="Private note",
        )
        decision = dict(
            public_crop_id=parent.pk,
            base_version=parent.version,
            target_id=target.pk,
            expected_updated_at=target.updated_at.isoformat(),
            push_fields=["notes"],
        )
        result = self.selection_import(
            parent, [], decisions=[decision], accepted_public_library_terms=True
        )
        self.assertEqual(result.status_code, 403, result.data)
        self.assertEqual(result.data["code"], "public_library_direct_edit_required")

    def publish_current_crop(self):
        return self.client.post(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/',
            {
                'accepted_public_library_terms': True,
                'crop_species_id': self.species.id,
                'original_language_code': 'en',
            },
            format='json',
        )

    def test_publish_project_crop_creates_separate_public_crop(self):
        self.crop.display_color = '#445566'
        self.crop.save()
        response = self.publish_current_crop()

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data['operation'], 'created')
        # Publishing a variety also auto-creates the species-level general
        # entry, since none existed yet for this species.
        self.assertEqual(PublicCrop.objects.count(), 2)
        public_crop = PublicCrop.objects.get(variety='Bijella')
        self.assertEqual(public_crop.name, self.crop.name)
        self.assertEqual(public_crop.variety, self.crop.variety)
        self.assertEqual(public_crop.source_project_crop, self.crop)
        self.assertEqual(public_crop.crop_species, self.species)
        self.assertEqual(public_crop.original_language_code, 'en')
        self.assertEqual(public_crop.display_color, '')
        self.assertEqual(public_crop.seed_packages[0]['size_value'], 25.0)
        self.assertEqual(response.data['duplicates'], [])
        general_public_crop = PublicCrop.objects.get(variety='')
        self.assertEqual(general_public_crop.crop_species, self.species)
        self.assertEqual(general_public_crop.growth_duration_days, 50)
        self.assertEqual(general_public_crop.display_color, '')
        self.assertTrue(
            DocumentConsent.objects.filter(
                user=self.user,
                document=DocumentConsent.DOCUMENT_PUBLIC_LIBRARY,
            ).exists()
        )

    def test_perennial_publishing_requests_the_window_when_harvest_data_is_missing(self) -> None:
        self.crop.life_cycle = 'perennial'
        self.crop.planning_type = 'perennial'
        self.crop.standing_time_years = 20
        self.crop.growth_duration_days = None
        self.crop.harvest_duration_days = None
        gaps = get_public_required_field_gaps(self.crop)
        self.assertEqual([(gap.field, gap.label_key) for gap in gaps], [
            ('annual_harvest_window', 'annualHarvest.window'),
        ])
        self.crop.annual_harvest_window = '09-01/10-15'
        self.assertEqual(get_public_required_field_gaps(self.crop), [])
        self.crop.annual_harvest_window = ''
        self.crop.growth_duration_days = 760
        self.crop.harvest_duration_days = 0
        self.assertEqual(get_public_required_field_gaps(self.crop), [])

    def test_annual_publishing_requires_only_growth_duration(
        self,
    ) -> None:
        self.crop.life_cycle = 'annual'
        self.crop.growth_duration_days = None
        self.crop.harvest_duration_days = None
        self.crop.save()

        self.assertEqual(
            [gap.field for gap in get_public_required_field_gaps(self.crop)],
            ['growth_duration_days'],
        )

        preview = self.client.get(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/preview/',
            {'crop_species_id': self.species.id, 'original_language_code': 'en'},
        )
        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        self.assertFalse(preview.data['can_publish'])
        self.assertEqual(preview.data['blocking_reasons'], ['missing_required_fields'])
        self.assertEqual(
            [item['field'] for item in preview.data['missing_required_fields']],
            ['growth_duration_days'],
        )

        # Filling only growth_duration_days unblocks publishing; the preview no longer
        # reports optional timing fields.
        self.crop.growth_duration_days = 55
        self.crop.save()
        preview_ready = self.client.get(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/preview/',
            {'crop_species_id': self.species.id, 'original_language_code': 'en'},
        )
        self.assertEqual(preview_ready.status_code, status.HTTP_200_OK)
        self.assertTrue(preview_ready.data['can_publish'])
        self.assertEqual(preview_ready.data['missing_required_fields'], [])
        self.assertNotIn('missing_recommended_fields', preview_ready.data)

        published = self.publish_current_crop()
        self.assertEqual(published.status_code, status.HTTP_201_CREATED, published.data)
        entry = PublicCrop.objects.get(variety=self.crop.variety)
        self.assertEqual(entry.growth_duration_days, 55)
        self.assertIsNone(entry.harvest_duration_days)

    def test_perennial_with_window_and_without_durations_or_standing_time_can_publish(self) -> None:
        self.crop.life_cycle = 'perennial'
        self.crop.planning_type = 'perennial'
        self.crop.annual_harvest_window = '06-01/07-15'
        self.crop.growth_duration_days = None
        self.crop.harvest_duration_days = None
        self.crop.standing_time_years = None
        Crop.objects.filter(pk=self.crop.pk).update(
            life_cycle='perennial', planning_type='perennial',
            annual_harvest_window='06-01/07-15',
            growth_duration_pre_cultivation_days=None,
            harvest_duration_days=None,
            standing_time_years=None,
        )
        self.crop.refresh_from_db()

        self.assertEqual(get_public_required_field_gaps(self.crop), [])

        preview = self.client.get(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/preview/',
            {'crop_species_id': self.species.id, 'original_language_code': 'en'},
        )
        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        self.assertTrue(preview.data['can_publish'])
        self.assertEqual(preview.data['missing_required_fields'], [])

        published = self.publish_current_crop()
        self.assertEqual(published.status_code, status.HTTP_201_CREATED, published.data)
        entry = PublicCrop.objects.get(variety=self.crop.variety)
        self.assertEqual(entry.annual_harvest_window, '06-01/07-15')
        self.assertIsNone(entry.standing_time_years)

    def test_perennial_without_window_lists_window_as_required(
        self,
    ) -> None:
        Crop.objects.filter(pk=self.crop.pk).update(
            life_cycle='perennial', planning_type='perennial',
            annual_harvest_window='',
            growth_duration_pre_cultivation_days=None,
            harvest_duration_days=None,
            standing_time_years=None,
        )
        self.crop.refresh_from_db()

        preview = self.client.get(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/preview/',
            {'crop_species_id': self.species.id, 'original_language_code': 'en'},
        )
        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        self.assertFalse(preview.data['can_publish'])
        self.assertEqual(
            [item['field'] for item in preview.data['missing_required_fields']],
            ['annual_harvest_window'],
        )

    def test_publish_inline_field_updates_preview_does_not_write_and_publish_persists_atomically(
        self,
    ) -> None:
        self.crop.growth_duration_days = None
        self.crop.harvest_duration_days = None
        self.crop.save()

        preview = self.client.post(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/preview/',
            {
                'crop_species_id': self.species.id,
                'original_language_code': 'en',
                'field_updates': {'growth_duration_days': 62},
            },
            format='json',
        )
        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        self.assertTrue(preview.data['can_publish'])
        self.assertEqual(preview.data['missing_required_fields'], [])
        self.crop.refresh_from_db()
        self.assertIsNone(self.crop.growth_duration_days)

        # Reject unknown fields and non-perennial perennial-only fields.
        bad_unknown = self.client.post(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/',
            {
                'accepted_public_library_terms': True,
                'crop_species_id': self.species.id,
                'original_language_code': 'en',
                'field_updates': {'growth_duration_days': 62, 'name': 'Injected'},
            },
            format='json',
        )
        self.assertEqual(bad_unknown.status_code, status.HTTP_400_BAD_REQUEST)

        bad_perennial = self.client.post(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/',
            {
                'accepted_public_library_terms': True,
                'crop_species_id': self.species.id,
                'original_language_code': 'en',
                'field_updates': {'standing_time_years': 5},
            },
            format='json',
        )
        self.assertEqual(bad_perennial.status_code, status.HTTP_400_BAD_REQUEST)

        # Stale expected_updated_at fails with 409 and leaves crop untouched.
        stale = self.client.post(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/',
            {
                'accepted_public_library_terms': True,
                'crop_species_id': self.species.id,
                'original_language_code': 'en',
                'expected_updated_at': '2020-01-01T00:00:00+00:00',
                'field_updates': {'growth_duration_days': 62},
            },
            format='json',
        )
        self.assertEqual(stale.status_code, status.HTTP_409_CONFLICT)
        self.crop.refresh_from_db()
        self.assertIsNone(self.crop.growth_duration_days)

        # Failed publish (missing terms) rolls back field_updates atomically.
        failed = self.client.post(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/',
            {
                'accepted_public_library_terms': False,
                'crop_species_id': self.species.id,
                'original_language_code': 'en',
                'field_updates': {'growth_duration_days': 62},
            },
            format='json',
        )
        self.assertEqual(failed.status_code, status.HTTP_400_BAD_REQUEST)
        self.crop.refresh_from_db()
        self.assertIsNone(self.crop.growth_duration_days)

        # Explicit publish persists field_updates on both private crop and published entry.
        published = self.client.post(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/',
            {
                'accepted_public_library_terms': True,
                'crop_species_id': self.species.id,
                'original_language_code': 'en',
                'expected_updated_at': self.crop.updated_at.isoformat(),
                'field_updates': {'growth_duration_days': 62},
            },
            format='json',
        )
        self.assertEqual(published.status_code, status.HTTP_201_CREATED, published.data)
        self.crop.refresh_from_db()
        self.assertEqual(self.crop.growth_duration_days, 62)
        self.assertIsNone(self.crop.harvest_duration_days)
        entry = PublicCrop.objects.get(variety=self.crop.variety)
        self.assertEqual(entry.growth_duration_days, 62)
        self.assertIsNone(entry.harvest_duration_days)

    def test_perennial_harvest_timing_round_trips_through_the_public_library(self) -> None:
        self.crop.life_cycle = 'perennial'
        self.crop.planning_type = 'perennial'
        self.crop.standing_time_years = 20
        self.crop.growth_duration_days = None
        self.crop.harvest_duration_days = None
        self.crop.annual_harvest_window = '12-15/01-20'
        self.crop.first_harvest_delay_years = 0
        self.crop.save()

        response = self.publish_current_crop()
        self.assertEqual(response.status_code, 201, response.data)
        public_crop = PublicCrop.objects.get(variety=self.crop.variety)
        public_url = f'/openfarmplanner/api/public-crops/{public_crop.pk}/'
        response = self.client.get(public_url)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['annual_harvest_window'], '12-15/01-20')
        self.assertEqual(response.data['first_harvest_delay_years'], 0)
        snapshot = public_crop.revisions.get(version=public_crop.version).snapshot
        self.assertEqual(snapshot['annual_harvest_window'], '12-15/01-20')
        self.assertEqual(snapshot['first_harvest_delay_years'], 0)

        target = Project.objects.create(name='Other library project', slug='other-library-project')
        ProjectMembership.objects.create(user=self.user, project=target, role='admin')
        imported = self.client.post(
            f'{public_url}import/', {}, format='json', HTTP_X_PROJECT_ID=str(target.pk),
        )
        self.assertEqual(imported.status_code, 201, imported.data)
        linked = Crop.objects.get(pk=imported.data['crop']['id'])
        self.assertEqual(linked.source_public_crop, public_crop)
        self.assertEqual(linked.annual_harvest_window, '12-15/01-20')
        self.assertEqual(linked.first_harvest_delay_years, 0)

    def test_public_crop_response_exposes_project_crop_unit_aliases(self):
        PublicCrop.objects.create(
            name='Carrot',
            variety='Nantes',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species,
            created_by=self.user,
            cultivation_types=['direct_sowing', 'pre_cultivation'],
            distance_within_row_m=Decimal('0.30'),
            row_spacing_m=Decimal('0.44'),
            sowing_depth_m=Decimal('0.02'),
            seed_rate_by_cultivation={
                'direct_sowing': {'value': 12, 'unit': 'seeds_per_lfm'},
                'pre_cultivation': {'value': 3, 'unit': 'seeds_per_plant'},
            },
        )

        response = self.client.get('/openfarmplanner/api/public-crops/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        public_crop = response.data['results'][0]
        self.assertEqual(public_crop['distance_within_row_m'], 0.3)
        self.assertEqual(public_crop['distance_within_row_cm'], 30)
        self.assertEqual(public_crop['row_spacing_m'], 0.44)
        self.assertEqual(public_crop['row_spacing_cm'], 44)
        self.assertEqual(public_crop['sowing_depth_m'], 0.02)
        self.assertEqual(public_crop['sowing_depth_cm'], 2)
        self.assertEqual(
            public_crop['seed_requirements'],
            {
                'direct_sowing': {'value': 12, 'unit': 'seeds_per_lfm'},
                'pre_cultivation': {'value': 3, 'unit': 'seeds_per_plant'},
            },
        )
        self.assertEqual(public_crop['seed_rate_direct_value'], 12)
        self.assertEqual(public_crop['seed_rate_direct_unit'], 'seeds_per_lfm')
        self.assertEqual(public_crop['seed_rate_pre_cultivation_value'], 3)
        self.assertEqual(public_crop['seed_rate_pre_cultivation_unit'], 'seeds_per_plant')

    def test_public_crop_response_omits_seed_safety_margin(self):
        # The safety margin is a farm-specific planning decision, not a
        # property of the crop, so it is not public-library data.
        PublicCrop.objects.create(
            name='Carrot',
            variety='Nantes',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species,
            created_by=self.user,
            cultivation_types=['direct_sowing'],
        )

        response = self.client.get('/openfarmplanner/api/public-crops/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        public_crop = response.data['results'][0]
        self.assertNotIn('sowing_calculation_safety_percent', public_crop)
        self.assertNotIn('sowing_calculation_safety_percent_direct', public_crop)
        self.assertNotIn('sowing_calculation_safety_percent_pre_cultivation', public_crop)

    def test_publish_keeps_the_seed_safety_margin_out_of_the_public_entry(self):
        self.crop.sowing_calculation_safety_percent = 15
        self.crop.save()

        response = self.publish_current_crop()

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        public_crop = PublicCrop.objects.get(variety='Bijella')
        self.assertFalse(hasattr(public_crop, 'sowing_calculation_safety_percent'))
        self.assertNotIn('sowing_calculation_safety_percent', response.data['public_crop'])

    def test_publish_requires_public_library_contribution_terms(self):
        response = self.client.post(f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/', {}, format='json')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'public_library_terms_required')
        self.assertEqual(PublicCrop.objects.count(), 0)

    def test_guest_demo_user_cannot_publish_to_public_library(self):
        demo_session = create_guest_demo_session()
        demo_crop = Crop.objects.filter(project=demo_session.project).first()
        self.client.force_authenticate(user=demo_session.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(demo_session.project_id)

        response = self.client.post(
            f'/openfarmplanner/api/crops/{demo_crop.id}/publish-public/',
            {'accepted_public_library_terms': True},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(response.data['code'], 'guest_demo_restricted')
        self.assertEqual(PublicCrop.objects.count(), 0)

    def test_publish_preview_reports_quality_gate_status(self):
        response = self.client.get(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/preview/',
            {'crop_species_id': self.species.id, 'original_language_code': 'en'},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(response.data['can_publish'])
        self.assertEqual(response.data['blocking_reasons'], [])
        self.assertEqual(response.data['crop_species']['name'], 'Lettuce')
        self.assertEqual(response.data['original_language_code'], 'en')
        self.assertEqual(response.data['missing_required_fields'], [])

    def test_publish_preview_names_a_missing_crop_species_and_language(self):
        self.crop.crop_species = None
        self.crop.save()

        response = self.client.get(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/preview/',
            {'original_language_code': 'xx'},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertFalse(response.data['can_publish'])
        self.assertEqual(
            response.data['blocking_reasons'],
            ['missing_crop_species', 'missing_original_language'],
        )

    def test_publish_preview_names_duplicates_as_blocking_reason(self):
        other_crop = Crop.objects.create(
            name='Lettuce', variety='Bijella', crop_species=self.species, project=self.project,
        )
        PublicCrop.objects.create(
            name='Lettuce',
            variety='Bijella',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species,
            created_by=self.user,
            source_project=self.project,
            source_project_crop=other_crop,
        )

        response = self.client.get(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/preview/',
            {'crop_species_id': self.species.id, 'original_language_code': 'en'},
        )

        self.assertFalse(response.data['can_publish'])
        self.assertEqual(response.data['blocking_reasons'], ['duplicates'])

    def test_republish_withdrawn_entry_whose_species_was_rejected_names_the_reason(self):
        """Regression: the 400 used to say can_publish=false with every check empty.

        Rejecting a species withdraws its entries and leaves the crop's FK on the
        rejected row, so a republish without an explicit species resolved none.
        """
        public_crop = PublicCrop.objects.create(
            name='Lettuce',
            variety='Bijella',
            status=PublicCrop.STATUS_WITHDRAWN,
            crop_species=self.species,
            original_language_code='en',
            created_by=self.user,
            source_project=self.project,
            source_project_crop=self.crop,
        )
        Crop.objects.filter(pk=self.crop.pk).update(source_public_crop=public_crop)
        CropSpecies.objects.filter(pk=self.species.pk).update(status=CropSpecies.STATUS_REJECTED)

        response = self.client.post(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/',
            {'accepted_public_library_terms': True, 'original_language_code': 'en'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'public_crop_publishing_checks_failed')
        self.assertFalse(response.data['checks']['can_publish'])
        self.assertIsNone(response.data['checks']['crop_species'])
        self.assertEqual(response.data['checks']['blocking_reasons'], ['crop_species_unavailable'])

    def test_publish_allows_a_freshly_proposed_crop_species(self):
        proposed_species = CropSpecies.objects.create(
            name='Zzz Testonly Kohlrabusch', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.user,
        )

        preview = self.client.get(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/preview/',
            {'crop_species_id': proposed_species.id, 'original_language_code': 'en'},
        )
        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        self.assertTrue(preview.data['can_publish'])
        self.assertEqual(preview.data['crop_species']['name'], 'Zzz Testonly Kohlrabusch')

        response = self.client.post(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/',
            {
                'accepted_public_library_terms': True,
                'crop_species_id': proposed_species.id,
                'original_language_code': 'en',
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        public_crop = PublicCrop.objects.get(variety='Bijella')
        self.assertEqual(public_crop.crop_species_id, proposed_species.id)
        proposed_species.refresh_from_db()
        self.assertEqual(proposed_species.status, CropSpecies.STATUS_PROPOSED)

    def test_publish_still_rejects_a_rejected_crop_species(self):
        rejected_species = CropSpecies.objects.create(
            name='Zzz Testonly Rutabusch', status=CropSpecies.STATUS_REJECTED, proposed_by=self.user,
        )

        preview = self.client.get(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/preview/',
            {'crop_species_id': rejected_species.id, 'original_language_code': 'en'},
        )
        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        self.assertFalse(preview.data['can_publish'])
        self.assertIsNone(preview.data['crop_species'])

        response = self.client.post(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/',
            {
                'accepted_public_library_terms': True,
                'crop_species_id': rejected_species.id,
                'original_language_code': 'en',
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'public_crop_publishing_checks_failed')
        self.assertEqual(response.data['checks']['blocking_reasons'], ['crop_species_unavailable'])
        self.assertEqual(PublicCrop.objects.count(), 0)

    def test_publish_preview_blocks_missing_required_public_fields(self):
        self.crop.variety = ''
        self.crop.save()

        response = self.client.get(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/preview/',
            {'crop_species_id': self.species.id, 'original_language_code': 'en'},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertFalse(response.data['can_publish'])
        self.assertEqual(response.data['blocking_reasons'], ['missing_required_fields'])
        self.assertEqual(response.data['missing_required_fields'][0]['field'], 'variety')

    def test_publish_as_general_crop_allows_empty_public_variety(self):
        response = self.client.post(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/',
            {
                'accepted_public_library_terms': True,
                'crop_species_id': self.species.id,
                'original_language_code': 'en',
                'publish_as_general': True,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        public_crop = PublicCrop.objects.get()
        self.assertEqual(public_crop.name, self.crop.name)
        self.assertEqual(public_crop.variety, '')
        self.assertEqual(public_crop.crop_species, self.species)

    def test_publish_preview_as_general_crop_does_not_require_variety(self):
        self.crop.variety = ''
        self.crop.save()

        response = self.client.get(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/preview/',
            {'crop_species_id': self.species.id, 'original_language_code': 'en', 'publish_as_general': 'true'},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(response.data['can_publish'])
        self.assertEqual(response.data['missing_required_fields'], [])

    def test_publish_preview_accepts_required_fields_inherited_from_general_crop(self):
        general_crop = Crop.objects.create(
            name='Lettuce',
            variety='',
            crop_species=self.species,
            growth_duration_days=55,
            harvest_duration_days=25,
            project=self.project,
        )
        self.assertIsNone(general_crop.variety_normalized)
        self.crop.growth_duration_days = None
        self.crop.harvest_duration_days = None
        self.crop.save()

        response = self.client.get(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/preview/',
            {'crop_species_id': self.species.id, 'original_language_code': 'en'},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['missing_required_fields'], [])
        self.assertTrue(response.data['can_publish'])

        publish = self.publish_current_crop()
        self.assertEqual(publish.status_code, status.HTTP_201_CREATED)
        # The durations come from the private Kultur, so they go to the new
        # general entry built from it, never onto the variety (#2417).
        variety_entry = PublicCrop.objects.get(source_project_crop=self.crop)
        self.assertIsNone(variety_entry.growth_duration_days)
        self.assertIsNone(variety_entry.harvest_duration_days)
        general_entry = PublicCrop.objects.get(crop_species=self.species, variety_normalized='')
        self.assertEqual(general_entry.growth_duration_days, 55)
        self.assertEqual(general_entry.harvest_duration_days, 25)

    def test_publish_keeps_inherited_required_values_an_existing_general_entry_lacks(self):
        PublicCrop.objects.create(
            name='Lettuce',
            variety='',
            crop_species=self.species,
            status=PublicCrop.STATUS_PUBLISHED,
            row_spacing_m=0.3,
        )
        Crop.objects.create(
            name='Lettuce',
            variety='',
            crop_species=self.species,
            growth_duration_days=55,
            harvest_duration_days=25,
            row_spacing_m=0.25,
            project=self.project,
        )
        self.crop.growth_duration_days = None
        self.crop.harvest_duration_days = None
        self.crop.row_spacing_m = None
        self.crop.save()

        publish = self.publish_current_crop()

        self.assertEqual(publish.status_code, status.HTTP_201_CREATED)
        variety_entry = PublicCrop.objects.get(source_project_crop=self.crop)
        # Required durations stay so the entry remains complete; the optional
        # spacing is left to the existing general entry's own value.
        self.assertEqual(variety_entry.growth_duration_days, 55)
        self.assertEqual(variety_entry.harvest_duration_days, 25)
        self.assertIsNone(variety_entry.row_spacing_m)

    def test_publish_preview_allows_update_of_owned_public_crop(self):
        public_crop = PublicCrop.objects.create(
            name=self.crop.name,
            variety=self.crop.variety,
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species,
            created_by=self.user,
            source_project=self.project,
            source_project_crop=self.crop,
        )
        self.crop.source_public_crop = public_crop
        self.crop.source_public_version = public_crop.version
        self.crop.save(update_fields=['source_public_crop', 'source_public_version'])

        response = self.client.get(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/preview/',
            {'crop_species_id': self.species.id, 'original_language_code': 'en'},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(response.data['can_publish'])
        self.assertEqual(response.data['duplicates'], [])

    def test_publish_rejects_duplicates_with_conflict_response(self):
        other_crop = Crop.objects.create(
            name='Lettuce',
            variety='Bijella',
            crop_species=self.species,
            project=self.project,
        )
        PublicCrop.objects.create(
            name='Lettuce',
            variety='Bijella',
            status='published',
            crop_species=self.species,
            created_by=self.user,
            source_project=self.project,
            source_project_crop=other_crop,
        )

        response = self.publish_current_crop()

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'duplicate_public_crop')
        self.assertEqual(response.data['detail'], 'A similar public crop already exists.')
        self.assertEqual(len(response.data['duplicates']), 1)
        self.assertEqual(response.data['duplicates'][0]['name'], 'Lettuce')
        self.assertTrue(response.data['duplicates'][0]['is_mine'])
        self.assertEqual(response.data['normalized_identity']['name'], 'lettuce')
        self.assertEqual(response.data['normalized_identity']['variety'], 'bijella')
        self.assertEqual(PublicCrop.objects.count(), 1)

    def test_publish_conflict_response_flags_foreign_duplicates_as_not_mine(self):
        other_user = User.objects.create_user(username='foreign-owner', email='foreign@example.com', password='testpass', is_active=True)
        other_crop = Crop.objects.create(
            name='Lettuce',
            variety='Bijella',
            crop_species=self.species,
            project=self.project,
        )
        PublicCrop.objects.create(
            name='Lettuce',
            variety='Bijella',
            status='published',
            crop_species=self.species,
            created_by=other_user,
            source_project=self.project,
            source_project_crop=other_crop,
        )

        response = self.publish_current_crop()

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(len(response.data['duplicates']), 1)
        self.assertFalse(response.data['duplicates'][0]['is_mine'])

    def test_second_publish_updates_own_linked_public_crop_and_increments_version(self):
        first_publish = self.publish_current_crop()
        self.assertEqual(first_publish.status_code, status.HTTP_201_CREATED)
        public_crop_id = first_publish.data['public_crop']['id']

        self.crop.notes = 'Updated local notes'
        self.crop.save()

        second_publish = self.publish_current_crop()

        self.assertEqual(second_publish.status_code, status.HTTP_200_OK)
        self.assertEqual(second_publish.data['operation'], 'updated')
        self.assertEqual(second_publish.data['public_crop']['id'], public_crop_id)
        # variety entry (updated in place) + the general entry auto-created on first publish
        self.assertEqual(PublicCrop.objects.count(), 2)

        updated_public = PublicCrop.objects.get(id=public_crop_id)
        self.assertEqual(updated_public.version, 2)
        self.assertEqual(updated_public.notes, 'Updated local notes')

    def test_publish_links_local_crop_to_its_owned_public_entry(self):
        response = self.publish_current_crop()
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        public_crop_id = response.data['public_crop']['id']

        self.crop.refresh_from_db()
        self.assertEqual(self.crop.source_public_crop_id, public_crop_id)
        self.assertEqual(
            self.crop.source_public_version,
            PublicCrop.objects.get(id=public_crop_id).version,
        )
        # A freshly published crop matches its entry, so no pull is pending and
        # the "Importiert" origin must not be set on the user's own row.
        self.assertFalse(self.crop.is_modified_from_source)
        self.assertNotEqual(self.crop.origin_type, Crop.ORIGIN_IMPORTED)

    def test_publish_updates_own_imported_public_crop(self):
        own_public = PublicCrop.objects.create(
            name='Carrot',
            variety='Mokum',
            status='published',
            crop_species=self.species,
            original_language_code='en',
            created_by=self.user,
            source_project=self.project,
            version=3,
        )
        self.crop.source_public_crop = own_public
        self.crop.source_public_version = own_public.version
        self.crop.name = 'Carrot'
        self.crop.variety = 'Mokum'
        self.crop.notes = 'Refined owner notes'
        self.crop.seed_supplier = 'Reinsaat'
        self.crop.save()

        response = self.publish_current_crop()

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['operation'], 'updated')
        self.assertEqual(response.data['public_crop']['id'], own_public.id)

        own_public.refresh_from_db()
        self.assertEqual(own_public.version, 4)
        self.assertEqual(own_public.notes, 'Refined owner notes')

    def test_publish_does_not_update_foreign_source_public_crop(self):
        other_user = User.objects.create_user(username='other-owner', email='other@example.com', password='testpass', is_active=True)
        foreign_public = PublicCrop.objects.create(
            name='Lettuce',
            variety='Bijella',
            status='published',
            crop_species=self.species,
            created_by=other_user,
            source_project=self.project,
            source_project_crop=self.crop,
            version=5,
        )
        self.crop.source_public_crop = foreign_public
        self.crop.save()

        response = self.publish_current_crop()

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'duplicate_public_crop')
        foreign_public.refresh_from_db()
        self.assertEqual(foreign_public.version, 5)
        self.assertEqual(PublicCrop.objects.count(), 1)

    def test_publish_rejects_duplicates_using_normalized_fields(self):
        PublicCrop.objects.create(
            name=' Lettuce ',
            variety='BIJELLA',
            status='published',
            crop_species=self.species,
            created_by=self.user,
            source_project=self.project,
        )
        self.crop.name = '  lettuce'
        self.crop.variety = 'bijella  '
        self.crop.save()

        response = self.publish_current_crop()

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(len(response.data['duplicates']), 1)
        self.assertEqual(PublicCrop.objects.count(), 1)

    def test_publish_allows_new_public_crop_for_different_normalized_identity(self):
        other_crop = Crop.objects.create(
            name='Lettuce',
            variety='Bijella',
            crop_species=self.species,
            project=self.project,
        )
        PublicCrop.objects.create(
            name='Lettuce',
            variety='Bijella',
            status='published',
            crop_species=self.species,
            created_by=self.user,
            source_project=self.project,
            source_project_crop=other_crop,
        )
        self.crop.variety = 'Other Variety'
        self.crop.save()

        response = self.publish_current_crop()

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        # existing 'Bijella' duplicate + new 'Other Variety' + auto-created general entry
        self.assertEqual(PublicCrop.objects.count(), 3)

    def test_publish_does_not_touch_an_existing_general_public_crop(self):
        existing_general = PublicCrop.objects.create(
            name='Lettuce',
            variety='',
            status='published',
            crop_species=self.species,
            created_by=self.user,
            growth_duration_days=99,
            harvest_duration_days=99,
        )

        response = self.publish_current_crop()

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(PublicCrop.objects.filter(variety='').count(), 1)
        existing_general.refresh_from_db()
        self.assertEqual(existing_general.growth_duration_days, 99)
        self.assertEqual(existing_general.version, 1)

    def test_general_kultur_uses_existing_owned_general_public_entry_from_another_project(self):
        """Publishing a Sorte should connect the local Kultur to the user's general entry."""
        other_project = Project.objects.create(name='Previous Project', slug='previous-project')
        ProjectMembership.objects.create(user=self.user, project=other_project, role='admin')
        other_general_kultur = Crop.objects.create(
            name='Lettuce',
            crop_species=self.species,
            growth_duration_days=99,
            harvest_duration_days=99,
            project=other_project,
        )
        existing_general = PublicCrop.objects.create(
            name='Lettuce',
            variety='',
            status='published',
            crop_species=self.species,
            created_by=self.user,
            source_project=other_project,
            source_project_crop=other_general_kultur,
            growth_duration_days=99,
            harvest_duration_days=99,
        )
        general_kultur = self._create_general_kultur()

        response = self.publish_current_crop()

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(PublicCrop.objects.filter(variety='').count(), 1)
        existing_general.refresh_from_db()
        self.assertEqual(existing_general.source_project_crop, other_general_kultur)

        rows = {
            row['id']: row
            for row in self.client.get('/openfarmplanner/api/crops/').data['results']
        }
        general_row = rows[general_kultur.id]
        self.assertEqual(general_row['owned_public_crop_id'], existing_general.id)
        self.assertEqual(general_row['owned_public_crop_role'], 'contributor')
        self.assertIsNone(general_row['public_publish_blocked_reason'])

    def test_publishing_general_kultur_updates_existing_owned_general_public_entry(
        self,
    ):
        other_project = Project.objects.create(name='Previous Project', slug='previous-project')
        ProjectMembership.objects.create(user=self.user, project=other_project, role='admin')
        other_general_kultur = Crop.objects.create(
            name='Lettuce',
            crop_species=self.species,
            growth_duration_days=99,
            harvest_duration_days=99,
            project=other_project,
        )
        existing_general = PublicCrop.objects.create(
            name='Lettuce',
            variety='',
            status='published',
            crop_species=self.species,
            created_by=self.user,
            source_project=other_project,
            source_project_crop=other_general_kultur,
            growth_duration_days=99,
            harvest_duration_days=99,
            version=3,
        )
        general_kultur = self._create_general_kultur(
            growth_duration_days=60,
            harvest_duration_days=30,
        )

        response = self.client.post(
            f'/openfarmplanner/api/crops/{general_kultur.id}/publish-public/',
            {
                'accepted_public_library_terms': True,
                'crop_species_id': self.species.id,
                'original_language_code': 'en',
                'publish_as_general': True,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['operation'], 'updated')
        self.assertEqual(response.data['public_crop']['id'], existing_general.id)
        self.assertEqual(PublicCrop.objects.filter(variety='').count(), 1)
        existing_general.refresh_from_db()
        self.assertEqual(existing_general.source_project_crop, general_kultur)
        self.assertEqual(existing_general.growth_duration_days, 60)
        self.assertEqual(existing_general.version, 4)

    def _create_general_kultur(self, **overrides) -> Crop:
        return Crop.objects.create(
            name=overrides.pop('name', 'Lettuce'),
            crop_species=self.species,
            growth_duration_days=overrides.pop('growth_duration_days', 60),
            harvest_duration_days=overrides.pop('harvest_duration_days', 30),
            project=self.project,
            **overrides,
        )

    def test_publishing_a_sorte_records_the_general_kultur_as_the_entry_owner(self):
        """The species-level entry belongs to the Kultur, not to the Sorte.

        Publishing a Sorte creates the species-level entry alongside it. If that
        entry kept pointing at the Sorte, the Kultur the user then sees as
        published would not be recognized as published at all and its menu would
        keep offering "publish" instead of "update library".
        """
        general_kultur = self._create_general_kultur()

        response = self.publish_current_crop()

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        general_public_crop = PublicCrop.objects.get(variety='')
        self.assertEqual(general_public_crop.source_project_crop, general_kultur)
        self.assertEqual(general_public_crop.source_project, self.project)
        self.assertEqual(
            PublicCrop.objects.get(variety='Bijella').source_project_crop,
            self.crop,
        )

    def test_publishing_a_sorte_derives_the_canonical_species_name_for_general_and_variety(self):
        general_kultur = self._create_general_kultur(name='t')
        self.crop.name = 'PublishCopy 1787901718647'
        self.crop.save(update_fields=['name', 'name_normalized', 'updated_at'])

        response = self.publish_current_crop()

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        general_public_crop = PublicCrop.objects.get(variety='')
        self.assertEqual(general_public_crop.name, self.species.canonical_name('en'))
        self.assertEqual(general_public_crop.source_project_crop, general_kultur)
        self.assertEqual(
            PublicCrop.objects.get(variety='Bijella').name,
            self.species.canonical_name('en'),
        )

    def test_publishing_a_sorte_without_a_general_kultur_keeps_the_sorte_as_owner(self):
        """Nothing else can own the entry when the project has no general Kultur."""
        self.publish_current_crop()

        self.assertEqual(PublicCrop.objects.get(variety='').source_project_crop, self.crop)

    def test_publishing_a_sorte_keeps_species_invariant_fields_off_the_variety_entry(self):
        """crop_family / nutrient_demand describe the species: the Sorte's public
        variety entry never carries them, and the species-level entry takes them
        from the project's general Kultur, not from the Sorte."""
        general_kultur = self._create_general_kultur(
            crop_family_id='Asteraceae', nutrient_demand='high',
        )
        # A stale value on the Sorte itself must be ignored on publish.
        Crop.objects.filter(pk=self.crop.pk).update(crop_family_id='Poaceae', nutrient_demand='low')

        response = self.publish_current_crop()
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)

        variety_entry = PublicCrop.objects.get(variety='Bijella')
        self.assertIsNone(variety_entry.crop_family_id)
        self.assertEqual(variety_entry.nutrient_demand, '')

        general_entry = PublicCrop.objects.get(variety='')
        self.assertEqual(general_entry.source_project_crop, general_kultur)
        self.assertEqual(general_entry.crop_family_id, 'Asteraceae')
        self.assertEqual(general_entry.nutrient_demand, 'high')

    def test_updating_a_sorte_entry_does_not_wipe_a_curated_species_invariant_value(self):
        """The project-side update omits these fields, so a value curated on the
        public variety entry survives."""
        self._create_general_kultur(crop_family_id='Asteraceae')
        self.publish_current_crop()
        variety_entry = PublicCrop.objects.get(variety='Bijella')
        PublicCrop.objects.filter(pk=variety_entry.pk).update(
            crop_family_id='Lamiaceae', nutrient_demand='medium',
        )

        self.crop.notes = 'Local edit to trigger an update'
        self.crop.save()
        response = self.publish_current_crop()
        self.assertEqual(response.data['operation'], 'updated')

        variety_entry.refresh_from_db()
        self.assertEqual(variety_entry.crop_family_id, 'Lamiaceae')
        self.assertEqual(variety_entry.nutrient_demand, 'medium')

    def test_general_kultur_published_through_a_sorte_uses_the_general_rows_own_values(self):
        general_kultur = self._create_general_kultur()
        self.publish_current_crop()

        general_kultur.refresh_from_db()
        general_public_crop = PublicCrop.objects.get(variety='')
        self.assertEqual(general_kultur.source_public_crop, general_public_crop)
        self.assertEqual(general_kultur.source_public_version, general_public_crop.version)
        self.assertEqual(general_kultur.origin_type, Crop.ORIGIN_MANUAL)
        self.assertEqual(general_public_crop.growth_duration_days, 60)
        self.assertEqual(general_public_crop.notes, general_kultur.notes)
        self.assertFalse(has_pending_public_crop_update(general_kultur))
        self.assertEqual(PublicCrop.objects.get(variety=self.crop.variety).growth_duration_days, 50)
        rows = {row['id']: row for row in self.client.get('/openfarmplanner/api/crops/').data['results']}
        general_row = rows[general_kultur.id]
        self.assertEqual(general_row['owned_public_crop_id'], general_public_crop.id)
        self.assertEqual(general_row['owned_public_crop_role'], 'contributor')
        self.assertEqual(general_row['public_publish_blocked_reason'], 'no_local_changes')
        self.assertFalse(general_row['public_update_available'])

    def test_linked_variety_parent_fixes_the_species_in_preview_and_publish(self):
        entry = PublicCrop.objects.create(
            name='Public lettuce', crop_species=self.species, status=PublicCrop.STATUS_PUBLISHED,
        )
        parent = self._create_general_kultur(source_public_crop=entry)
        other = CropSpecies.objects.create(name='Other crop')
        url = f'/openfarmplanner/api/crops/{self.crop.pk}/publish-public/'
        preview = self.client.get(f'{url}preview/', {'original_language_code': 'en'})
        self.assertEqual(preview.data['variety_parent']['id'], parent.pk)
        self.assertTrue(preview.data['variety_parent']['already_linked'])
        self.assertEqual(preview.data['variety_parent']['library_entry']['id'], entry.pk)
        payload = {'accepted_public_library_terms': True, 'original_language_code': 'en'}
        mismatch = self.client.post(url, {**payload, 'crop_species_id': other.pk}, format='json')
        self.assertEqual(mismatch.status_code, 409, mismatch.data)
        self.assertEqual(mismatch.data['code'], 'linked_parent_species_mismatch')
        general = self.client.post(url, {**payload, 'publish_as_general': True}, format='json')
        self.assertEqual(general.status_code, 409, general.data)
        self.assertEqual(general.data['code'], 'linked_parent_variety_required')
        self.assertEqual(PublicCrop.objects.count(), 1)
        published = self.client.post(url, payload, format='json')
        self.assertEqual(published.status_code, 201, published.data)
        self.assertEqual(published.data['public_crop']['crop_species'], self.species.pk)
        parent.refresh_from_db()
        self.assertEqual(parent.source_public_crop_id, entry.pk)

    def test_variety_publication_applies_explicit_parent_choices_atomically(self):
        parent = self._create_general_kultur(notes='Local parent notes')
        entry = PublicCrop.objects.create(
            name='Public lettuce', crop_species=self.species, status=PublicCrop.STATUS_PUBLISHED,
            version=2, growth_duration_days=77, notes='Public parent notes',
        )
        url = f'/openfarmplanner/api/crops/{self.crop.pk}/publish-public/'
        decision = {
            'crop_id': parent.pk, 'public_crop_id': entry.pk, 'already_linked': False,
            'expected_updated_at': parent.updated_at.isoformat(), 'base_version': 1,
            'pull_fields': ['growth_duration_pre_cultivation_days'], 'pin_fields': ['notes'],
        }
        body = {
            'accepted_public_library_terms': True, 'original_language_code': 'en',
            'crop_species_id': self.species.pk, 'variety_parent': decision,
        }
        stale = self.client.post(url, body, format='json')
        self.assertEqual(stale.status_code, 409, stale.data)
        self.assertEqual(stale.data['code'], 'variety_parent_changed')
        parent.refresh_from_db()
        self.assertIsNone(parent.source_public_crop_id)
        self.assertEqual(parent.growth_duration_days, 60)
        self.assertFalse(PublicCrop.objects.filter(variety=self.crop.variety).exists())

        decision['base_version'] = entry.version
        published = self.client.post(url, body, format='json')
        self.assertEqual(published.status_code, 201, published.data)
        parent.refresh_from_db()
        entry.refresh_from_db()
        self.assertEqual(parent.source_public_crop_id, entry.pk)
        self.assertEqual(parent.growth_duration_days, 77)
        self.assertEqual(parent.notes, 'Local parent notes')
        self.assertEqual(parent.library_pinned_fields, ['notes'])
        self.assertEqual(entry.notes, 'Public parent notes')
        self.assertEqual(published.data['public_crop']['growth_duration_pre_cultivation_days'], 50)

    def test_new_parent_entry_keeps_varieties_in_the_same_private_inheritance_group(self):
        parent = self._create_general_kultur(notes='Private parent values')
        other = CropSpecies.objects.create(name='Other official crop species')
        sibling = Crop.objects.create(
            name='Alternate local crop name', variety='Sibling', crop_species=self.species,
            project=self.project,
        )
        response = self.client.post(f'/openfarmplanner/api/crops/{self.crop.pk}/publish-public/', {
            'accepted_public_library_terms': True, 'original_language_code': 'en',
            'crop_species_id': other.pk, 'variety_parent': {
                'crop_id': parent.pk, 'public_crop_id': None, 'already_linked': False,
                'expected_updated_at': parent.updated_at.isoformat(),
            },
        }, format='json')
        self.assertEqual(response.status_code, 201, response.data)
        parent.refresh_from_db()
        sibling.refresh_from_db()
        self.assertEqual(parent.crop_species_id, other.pk)
        self.assertEqual(parent.source_public_crop.notes, 'Private parent values')
        self.assertEqual(sibling.crop_species_id, other.pk)
        result = self.client.get(f'/openfarmplanner/api/crops/{sibling.pk}/')
        self.assertEqual(result.data['general_crop'], parent.pk)

    def test_copublishing_rolls_back_the_general_entry_and_prior_varieties_on_failure(self):
        parent = self._create_general_kultur()
        second = Crop.objects.create(
            name=self.crop.name, variety='Second', project=self.project, crop_species=self.species,
        )
        duplicate = PublicCrop.objects.create(
            name=self.crop.name, variety=second.variety, crop_species=self.species,
            status=PublicCrop.STATUS_PUBLISHED,
        )
        selections = [
            {
                'crop_id': crop.pk, 'expected_updated_at': crop.updated_at.isoformat(),
                'public_crop_id': None,
            }
            for crop in (self.crop, second)
        ]
        url = f'/openfarmplanner/api/crops/{parent.pk}/publish-public/'
        payload = {
            'accepted_public_library_terms': True, 'original_language_code': 'en',
            'crop_species_id': self.species.pk, 'publish_as_general': True,
            'varieties': selections,
        }
        denied = self.client.post(url, payload, format='json')
        self.assertEqual(denied.status_code, 409, denied.data)
        self.assertEqual(denied.data['code'], 'duplicate_public_crop')
        self.assertEqual(denied.data['variety'], second.variety)
        self.assertEqual(list(PublicCrop.objects.values_list('pk', flat=True)), [duplicate.pk])
        for crop in (parent, self.crop, second):
            crop.refresh_from_db()
            self.assertIsNone(crop.source_public_crop_id)

        selections[1].update(public_crop_id=duplicate.pk, base_version=duplicate.version)
        published = self.client.post(url, payload, format='json')
        self.assertEqual(published.status_code, 201, published.data)
        self.assertEqual(
            published.data['varieties'], {'published': 1, 'linked': 1, 'pending_moderation': 0},
        )
        second.refresh_from_db()
        self.assertEqual(second.source_public_crop_id, duplicate.pk)

    def test_moderated_parent_choices_wait_for_approval(self):
        parent = self._create_general_kultur(notes='Private notes')
        entry = PublicCrop.objects.create(
            name='Public lettuce', crop_species=self.species, status=PublicCrop.STATUS_PUBLISHED,
            version=1, growth_duration_days=77,
        )
        contributor = User.objects.create_user(
            username='variety-parent-review', email='parent-review@example.com', password='pw',
        )
        ProjectMembership.objects.create(user=contributor, project=self.project, role='admin')
        self.client.force_authenticate(contributor)
        url = f'/openfarmplanner/api/crops/{self.crop.pk}/publish-public/'
        preview = self.client.get(f'{url}preview/', {'original_language_code': 'en'})
        self.assertTrue(preview.data['requires_moderation'])
        queued = self.client.post(url, {
            'accepted_public_library_terms': True, 'original_language_code': 'en',
            'crop_species_id': self.species.pk, 'variety_parent': {
                'crop_id': parent.pk, 'public_crop_id': entry.pk, 'already_linked': False,
                'expected_updated_at': parent.updated_at.isoformat(), 'base_version': 1,
                'pull_fields': ['growth_duration_pre_cultivation_days'], 'pin_fields': ['notes'],
            },
        }, format='json')
        self.assertEqual(queued.status_code, 202, queued.data)
        parent.refresh_from_db()
        self.assertIsNone(parent.source_public_crop_id)
        self.assertEqual(parent.growth_duration_days, 60)
        self.assertFalse(PublicCrop.objects.filter(
            variety=self.crop.variety, status=PublicCrop.STATUS_PUBLISHED,
        ).exists())

        proposal = queued.data['change_proposal']
        self.client.force_authenticate(self._make_moderator('variety-parent-moderator'))
        moderation_url = (
            f"/openfarmplanner/api/public-crops/{proposal['public_crop']}"
            f"/change-proposals/{proposal['id']}/approve/"
        )
        approved = self.client.post(
            moderation_url, reviewed_approval(proposal['id']), format='json',
        )
        self.assertEqual(approved.status_code, 200, approved.data)
        parent.refresh_from_db()
        self.crop.refresh_from_db()
        self.assertEqual(parent.source_public_crop_id, entry.pk)
        self.assertEqual(parent.growth_duration_days, 77)
        self.assertEqual(parent.notes, 'Private notes')
        self.assertEqual(parent.library_pinned_fields, ['notes'])
        self.assertEqual(self.crop.source_public_crop_id, proposal['public_crop'])

    def _keep_own_values_decision(self, parent, entry):
        return {
            'crop_id': parent.pk, 'public_crop_id': entry.pk, 'already_linked': False,
            'expected_updated_at': parent.updated_at.isoformat(), 'base_version': 1,
            'pull_fields': ['notes'], 'pin_fields': ['growth_duration_days'],
        }

    def _assert_own_values_kept(self, parent):
        parent.refresh_from_db()
        self.assertEqual(parent.source_public_crop_id, self._keep_entry.pk)
        self.assertEqual(parent.growth_duration_days, 110)
        self.assertEqual(parent.library_pinned_fields, ['growth_duration_pre_cultivation_days'])
        self.assertEqual(parent.notes, 'Library notes')
        self.assertEqual(parent.name, 'Karotte')

    def _create_keep_own_values_fixture(self):
        parent = self._create_general_kultur(
            name='Karotte', growth_duration_days=110, notes='',
        )
        self._keep_entry = PublicCrop.objects.create(
            name='Möhre', crop_species=self.species, status=PublicCrop.STATUS_PUBLISHED,
            version=1, growth_duration_days=100, notes='Library notes',
        )
        return parent

    def test_variety_publish_keeps_own_values_when_linking_the_parent(self):
        parent = self._create_keep_own_values_fixture()
        response = self.client.post(f'/openfarmplanner/api/crops/{self.crop.pk}/publish-public/', {
            'accepted_public_library_terms': True, 'original_language_code': 'en',
            'crop_species_id': self.species.pk,
            'variety_parent': self._keep_own_values_decision(parent, self._keep_entry),
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self._assert_own_values_kept(parent)

    def test_moderated_variety_publish_keeps_own_values_when_linking_the_parent(self):
        parent = self._create_keep_own_values_fixture()
        contributor = User.objects.create_user(
            username='keep-own-contributor', email='keep-own@example.com', password='pw',
        )
        ProjectMembership.objects.create(user=contributor, project=self.project, role='admin')
        self.client.force_authenticate(contributor)
        queued = self.client.post(f'/openfarmplanner/api/crops/{self.crop.pk}/publish-public/', {
            'accepted_public_library_terms': True, 'original_language_code': 'en',
            'crop_species_id': self.species.pk,
            'variety_parent': self._keep_own_values_decision(parent, self._keep_entry),
        }, format='json')
        self.assertEqual(queued.status_code, 202, queued.data)
        proposal = queued.data['change_proposal']
        self.client.force_authenticate(self._make_moderator('keep-own-moderator'))
        approved = self.client.post(
            f"/openfarmplanner/api/public-crops/{proposal['public_crop']}"
            f"/change-proposals/{proposal['id']}/approve/",
            reviewed_approval(proposal['id']), format='json',
        )
        self.assertEqual(approved.status_code, 200, approved.data)
        self._assert_own_values_kept(parent)

    def _queue_variety_with_parent(self, parent, entry, *, already_linked, username):
        contributor = User.objects.create_user(
            username=username, email=f'{username}@example.com', password='pw',
        )
        ProjectMembership.objects.create(user=contributor, project=self.project, role='admin')
        self.client.force_authenticate(contributor)
        queued = self.client.post(f'/openfarmplanner/api/crops/{self.crop.pk}/publish-public/', {
            'accepted_public_library_terms': True, 'original_language_code': 'en',
            'crop_species_id': self.species.pk,
            'variety_parent': {
                'crop_id': parent.pk, 'public_crop_id': entry.pk, 'already_linked': already_linked,
                'expected_updated_at': parent.updated_at.isoformat(), 'base_version': entry.version,
                'pull_fields': [], 'pin_fields': [],
            },
        }, format='json')
        self.assertEqual(queued.status_code, 202, queued.data)
        self.client.force_authenticate(self._make_moderator(f'{username}-moderator'))
        return queued.data['change_proposal']

    def _moderate_variety(self, proposal, action, body=None):
        base = (
            f"/openfarmplanner/api/public-crops/{proposal['public_crop']}"
            f"/change-proposals/{proposal['id']}/"
        )
        if action == 'review':
            return self.client.get(f'{base}review/')
        return self.client.post(
            f'{base}approve/', body or reviewed_approval(proposal['id']), format='json',
        )

    def _linked_parent_fixture(self):
        entry = PublicCrop.objects.create(
            name='Public lettuce', crop_species=self.species, status=PublicCrop.STATUS_PUBLISHED,
            version=1, growth_duration_days=77,
        )
        return self._create_general_kultur(source_public_crop=entry), entry

    def test_moderator_approves_a_variety_after_its_linked_parent_entry_changed(self):
        parent, entry = self._linked_parent_fixture()
        proposal = self._queue_variety_with_parent(
            parent, entry, already_linked=True, username='linked-parent',
        )
        PublicCrop.objects.filter(pk=entry.pk).update(
            version=2, growth_duration_pre_cultivation_days=80,
        )
        Crop.objects.filter(pk=parent.pk).update(notes='Saved again')

        review = self._moderate_variety(proposal, 'review')
        self.assertEqual(review.data['status'], 'approvable')
        approved = self._moderate_variety(proposal, 'approve')
        self.assertEqual(approved.status_code, 200, approved.data)
        self.crop.refresh_from_db()
        self.assertEqual(self.crop.source_public_crop_id, proposal['public_crop'])
        parent.refresh_from_db()
        self.assertEqual(parent.source_public_crop_id, entry.pk)

    def test_variety_approval_names_a_linked_parent_that_is_no_longer_usable(self):
        parent, entry = self._linked_parent_fixture()
        proposal = self._queue_variety_with_parent(
            parent, entry, already_linked=True, username='unlinked-parent',
        )
        Crop.objects.filter(pk=parent.pk).update(source_public_crop=None)

        denied = self._moderate_variety(proposal, 'approve')
        self.assertEqual(denied.status_code, 409, denied.data)
        self.assertEqual(denied.data['code'], 'variety_parent_changed')

        Crop.objects.filter(pk=parent.pk).update(source_public_crop=entry)
        PublicCrop.objects.filter(pk=entry.pk).update(status=PublicCrop.STATUS_WITHDRAWN)
        withdrawn = self._moderate_variety(proposal, 'approve')
        self.assertEqual(withdrawn.status_code, 409, withdrawn.data)
        self.assertEqual(withdrawn.data['code'], 'linked_parent_entry_unavailable')

    def test_moderator_confirms_a_changed_parent_that_still_has_to_be_linked(self):
        parent = self._create_general_kultur(notes='Private notes')
        entry = PublicCrop.objects.create(
            name='Public lettuce', crop_species=self.species, status=PublicCrop.STATUS_PUBLISHED,
            version=1, growth_duration_days=77,
        )
        proposal = self._queue_variety_with_parent(
            parent, entry, already_linked=False, username='unlinked-changed',
        )
        self.assertEqual(self._moderate_variety(proposal, 'review').data['status'], 'approvable')
        PublicCrop.objects.filter(pk=entry.pk).update(version=2)

        review = self._moderate_variety(proposal, 'review')
        self.assertEqual(review.data['status'], 'parent_changed')
        self.assertEqual(review.data['bulk_blocker'], 'parent_changed')
        strict = self._moderate_variety(proposal, 'approve')
        self.assertEqual(strict.status_code, 409, strict.data)
        self.assertEqual(strict.data['code'], 'variety_parent_changed')
        parent.refresh_from_db()
        self.assertIsNone(parent.source_public_crop_id)

        confirmed = self._moderate_variety(
            proposal, 'approve', reviewed_approval(proposal['id'], review_against_current=True),
        )
        self.assertEqual(confirmed.status_code, 200, confirmed.data)
        parent.refresh_from_db()
        self.assertEqual(parent.source_public_crop_id, entry.pk)
        self.assertEqual(parent.source_public_version, 2)

    def test_general_kultur_matching_the_created_entry_gets_the_baseline(self):
        general_kultur = self._create_general_kultur(
            growth_duration_days=self.crop.growth_duration_days,
            harvest_duration_days=self.crop.harvest_duration_days,
            notes=self.crop.notes,
        )
        self.publish_current_crop()

        general_kultur.refresh_from_db()
        general_public_crop = PublicCrop.objects.get(variety='')
        self.assertEqual(general_kultur.source_public_crop, general_public_crop)
        self.assertEqual(general_kultur.source_public_version, general_public_crop.version)
        self.assertFalse(has_pending_public_crop_update(general_kultur))

    def test_publishing_a_sorte_never_links_the_general_kultur_to_a_foreign_entry(self):
        publisher = User.objects.create_user(
            username='other-publisher', email='other@example.com', password='testpass',
        )
        foreign_general = PublicCrop.objects.create(
            name='Lettuce',
            variety='',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species,
            created_by=publisher,
            growth_duration_days=99,
            harvest_duration_days=99,
        )
        general_kultur = self._create_general_kultur()
        before = Crop.objects.filter(pk=general_kultur.pk).values().get()

        response = self.publish_current_crop()

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(Crop.objects.filter(pk=general_kultur.pk).values().get(), before)
        foreign_general.refresh_from_db()
        self.assertEqual(foreign_general.version, 1)
        self.assertEqual(foreign_general.growth_duration_days, 99)

    def test_publishing_a_sorte_keeps_an_existing_general_kultur_link(self):
        publisher = User.objects.create_user(
            username='other-publisher', email='other@example.com', password='testpass',
        )
        linked_entry = PublicCrop.objects.create(
            name='Lettuce',
            variety='',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species,
            created_by=publisher,
            growth_duration_days=99,
            harvest_duration_days=99,
            version=3,
        )
        general_kultur = self._create_general_kultur()
        link_project_crop_to_public_reference(
            crop=general_kultur, public_crop=linked_entry, pull_fields=[],
        )
        # A general entry this user owns through the Kultur exists as well; the
        # Sorte publish must still not move the existing link over to it.
        PublicCrop.objects.create(
            name='Lettuce',
            variety='',
            status=PublicCrop.STATUS_WITHDRAWN,
            crop_species=self.species,
            created_by=self.user,
            source_project_crop=general_kultur,
        )
        before = Crop.objects.filter(pk=general_kultur.pk).values().get()

        response = self.publish_current_crop()

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(Crop.objects.filter(pk=general_kultur.pk).values().get(), before)
        self.assertEqual(before['source_public_crop_id'], linked_entry.id)
        self.assertEqual(before['source_public_version'], 3)

    def test_republishing_a_sorte_links_the_general_kultur_to_its_own_entry(self):
        """An entry the Kultur already owns is linked on a later Sorte publish."""
        general_kultur = self._create_general_kultur(
            growth_duration_days=self.crop.growth_duration_days,
            harvest_duration_days=self.crop.harvest_duration_days,
            notes=self.crop.notes,
        )
        self.publish_current_crop()
        Crop.objects.filter(pk=general_kultur.pk).update(
            source_public_crop=None, source_public_version=None,
        )

        self.crop.notes = 'Changed Sorte notes'
        self.crop.save()
        response = self.publish_current_crop()

        self.assertEqual(response.data['operation'], 'updated')
        general_kultur.refresh_from_db()
        general_public_crop = PublicCrop.objects.get(variety='')
        self.assertEqual(general_kultur.source_public_crop, general_public_crop)
        self.assertEqual(general_kultur.source_public_version, general_public_crop.version)

    def test_published_crop_stays_in_sync_on_create_update_and_republish(self):
        """The published row itself is always baselined: its values are the entry's."""
        self._create_general_kultur()

        def assert_in_sync(expected_operation: str) -> None:
            response = self.publish_current_crop()
            self.assertEqual(response.data['operation'], expected_operation)
            self.crop.refresh_from_db()
            entry = PublicCrop.objects.get(variety='Bijella')
            self.assertEqual(self.crop.source_public_crop, entry)
            self.assertEqual(self.crop.source_public_version, entry.version)
            self.assertFalse(has_pending_public_crop_update(self.crop))
            row = next(
                row for row in self.client.get('/openfarmplanner/api/crops/').data['results']
                if row['id'] == self.crop.id
            )
            self.assertEqual(row['public_publish_blocked_reason'], 'no_local_changes')

        assert_in_sync('created')

        self.crop.growth_duration_days = 55
        self.crop.save()
        assert_in_sync('updated')

        entry = PublicCrop.objects.get(variety='Bijella')
        PublicCrop.objects.filter(pk=entry.pk).update(status=PublicCrop.STATUS_WITHDRAWN)
        self.crop.notes = 'Changed while withdrawn'
        self.crop.save()
        assert_in_sync('updated')
        self.assertEqual(PublicCrop.objects.get(pk=entry.pk).status, PublicCrop.STATUS_PUBLISHED)

    def test_general_kultur_published_through_a_sorte_reports_no_local_changes(self):
        """With identical values there is nothing to contribute, exactly as for a Sorte."""
        # Same values as the Sorte the entry was published from, so the
        # published fields of both sides match.
        general_kultur = self._create_general_kultur(
            growth_duration_days=self.crop.growth_duration_days,
            harvest_duration_days=self.crop.harvest_duration_days,
            notes=self.crop.notes,
            display_color=self.crop.display_color,
        )
        self.publish_current_crop()

        rows = {row['id']: row for row in self.client.get('/openfarmplanner/api/crops/').data['results']}
        self.assertEqual(rows[general_kultur.id]['public_publish_blocked_reason'], 'no_local_changes')

    def test_sorte_that_only_inherits_timing_reports_no_local_changes(self):
        """A Sorte whose timing comes from its general Kultur has nothing extra to
        contribute after publishing: the published entry already carries the
        resolved values, so the detail view shows the "Aktuell" badge, not a
        "Bibliothek aktualisieren" button."""
        self._create_general_kultur(
            growth_duration_days=50,
            harvest_duration_days=20,
            notes=self.crop.notes,
            display_color=self.crop.display_color,
        )
        self.crop.growth_duration_days = None
        self.crop.harvest_duration_days = None
        self.crop.save()
        self.publish_current_crop()

        rows = {row['id']: row for row in self.client.get('/openfarmplanner/api/crops/').data['results']}
        self.assertEqual(rows[self.crop.id]['public_publish_blocked_reason'], 'no_local_changes')

    def test_publishing_the_general_kultur_updates_the_entry_created_by_the_sorte(self):
        general_kultur = self._create_general_kultur(
            growth_duration_days=self.crop.growth_duration_days,
            harvest_duration_days=self.crop.harvest_duration_days,
            notes=self.crop.notes,
        )
        self.publish_current_crop()
        general_public_crop = PublicCrop.objects.get(variety='')
        general_kultur.refresh_from_db()
        general_kultur.growth_duration_days = 60
        general_kultur.save()

        response = self.client.post(
            f'/openfarmplanner/api/crops/{general_kultur.id}/publish-public/',
            {
                'accepted_public_library_terms': True,
                'crop_species_id': self.species.id,
                'original_language_code': 'en',
                'publish_as_general': True,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['operation'], 'updated')
        self.assertEqual(PublicCrop.objects.filter(variety='').count(), 1)
        general_public_crop.refresh_from_db()
        self.assertEqual(general_public_crop.growth_duration_days, 60)
        self.assertEqual(general_public_crop.version, 2)

    def test_publishing_one_sorte_keeps_the_local_kultur_group_together(self):
        """Publishing must link the whole Kultur group, not fork off the published Sorte.

        A project's Kultur groups its Sorten by ``crop_species`` as soon as one
        row has one, and by name while none has. Linking only the published
        Sorte would therefore leave the general Kultur and the unpublished
        Sorten behind as a second Kultur of the same name.
        """
        species = CropSpecies.objects.create(name='Raphanus sativus')
        kultur = Crop.objects.create(
            name='Radish',
            variety='',
            project=self.project,
            growth_duration_days=28,
            harvest_duration_days=14,
        )
        published_sorte = Crop.objects.create(
            name='Radish',
            variety='Cherry Belle',
            project=self.project,
            growth_duration_days=28,
            harvest_duration_days=14,
        )
        unpublished_sorte = Crop.objects.create(
            name='Radish',
            variety='French Breakfast',
            project=self.project,
            growth_duration_days=30,
            harvest_duration_days=14,
        )

        response = self.client.post(
            f'/openfarmplanner/api/crops/{published_sorte.id}/publish-public/',
            {
                'accepted_public_library_terms': True,
                'crop_species_id': species.id,
                'original_language_code': 'en',
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        radish_crops = Crop.objects.filter(project=self.project, name='Radish')
        self.assertEqual(radish_crops.count(), 3)
        self.assertEqual(radish_crops.filter(variety='').count(), 1)
        # One Kultur, not two: every row of the group resolves to the same
        # species, so the crop tree keeps showing a single "Radish" node.
        self.assertEqual({crop.crop_species_id for crop in radish_crops}, {species.id})
        published_sorte.refresh_from_db()
        unpublished_sorte.refresh_from_db()
        self.assertEqual(get_general_crop(published_sorte), kultur)
        self.assertEqual(get_general_crop(unpublished_sorte), kultur)

    def test_linking_a_sorte_to_a_public_entry_keeps_the_local_kultur_group_together(self):
        species = CropSpecies.objects.create(name='Cucurbita pepo')
        public_entry = PublicCrop.objects.create(
            name='Zucchini',
            variety='Black Beauty',
            status='published',
            crop_species=species,
            created_by=self.user,
            growth_duration_days=50,
            harvest_duration_days=40,
        )
        kultur = Crop.objects.create(name='Zucchini', variety='', project=self.project)
        linked_sorte = Crop.objects.create(
            name='Zucchini', variety='Black Beauty', project=self.project,
        )
        other_sorte = Crop.objects.create(
            name='Zucchini', variety='Costata Romanesco', project=self.project,
        )

        response = self.client.post(
            f'/openfarmplanner/api/crops/{linked_sorte.id}/link-public-crop/',
            {'public_crop_id': public_entry.id},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        zucchini_crops = Crop.objects.filter(project=self.project, name='Zucchini')
        self.assertEqual(zucchini_crops.count(), 3)
        self.assertEqual({crop.crop_species_id for crop in zucchini_crops}, {species.id})
        linked_sorte.refresh_from_db()
        other_sorte.refresh_from_db()
        self.assertEqual(get_general_crop(linked_sorte), kultur)
        self.assertEqual(get_general_crop(other_sorte), kultur)
        # linked_sorte has neither growth_duration_days nor
        # harvest_duration_days set, unlike the entry — so this link also
        # diverges and must not be recorded as already synced.
        self.assertIsNone(linked_sorte.source_public_version)

    def test_link_public_crop_links_general_kultur_to_foreign_general_entry(self):
        # The blocking-duplicate case the publishing wizard's "Mit diesem
        # Eintrag verknüpfen" action resolves: a general Kultur collides with
        # a general public entry someone else already published.
        other_user = User.objects.create_user(
            username='other-library-user', email='other-library@example.com', password='testpass', is_active=True,
        )
        species = CropSpecies.objects.create(name='Carrot')
        foreign_entry = PublicCrop.objects.create(
            name='Karotte',
            variety='',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=species,
            created_by=other_user,
            growth_duration_days=70,
            notes='Public description',
        )
        own_kultur = Crop.objects.create(
            name='Karotte',
            variety='',
            growth_duration_days=999,
            notes='My own private notes',
            project=self.project,
        )
        own_sorte = Crop.objects.create(
            name='Karotte', variety='Nantaise', growth_duration_days=75, harvest_duration_days=20, project=self.project,
        )

        response = self.client.post(
            f'/openfarmplanner/api/crops/{own_kultur.id}/link-public-crop/',
            {'public_crop_id': foreign_entry.id},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        own_kultur.refresh_from_db()
        self.assertEqual(own_kultur.crop_species_id, species.id)
        self.assertEqual(own_kultur.source_public_crop_id, foreign_entry.id)
        self.assertEqual(own_kultur.origin_type, Crop.ORIGIN_IMPORTED)
        # Linking must not silently change any local value.
        self.assertEqual(own_kultur.name, 'Karotte')
        self.assertEqual(own_kultur.growth_duration_days, 999)
        self.assertEqual(own_kultur.notes, 'My own private notes')
        # Content genuinely diverges from the entry it was linked to, so this
        # must surface as a pending pull ("Kultur aktualisieren"), not as an
        # already-synced copy — otherwise the only offered direction would be
        # a push that can never succeed for an entry this user doesn't own.
        self.assertIsNone(own_kultur.source_public_version)
        update_response = self.client.get(f'/openfarmplanner/api/crops/{own_kultur.id}/public-update/')
        self.assertEqual(update_response.status_code, status.HTTP_200_OK)
        self.assertTrue(update_response.data['available'])
        changed_fields = {change['field'] for change in update_response.data['changes']}
        self.assertIn('growth_duration_pre_cultivation_days', changed_fields)

        # The Kultur's Sorte can then be linked/published under the same
        # (now shared) species too.
        variety_response = self.client.post(
            f'/openfarmplanner/api/crops/{own_sorte.id}/publish-public/',
            {
                'accepted_public_library_terms': True,
                'crop_species_id': species.id,
                'original_language_code': 'de',
            },
            format='json',
        )
        self.assertIn(variety_response.status_code, (status.HTTP_200_OK, status.HTTP_201_CREATED))
        own_sorte.refresh_from_db()
        self.assertEqual(own_sorte.crop_species_id, species.id)
        self.assertEqual(get_general_crop(own_sorte), own_kultur)

    def _foreign_general_entry(self, species_name: str, **values) -> PublicCrop:
        other_user = User.objects.create_user(
            username=f'entry-owner-{species_name}', email=f'{species_name}@example.com',
            password='testpass', is_active=True,
        )
        return PublicCrop.objects.create(
            name=species_name,
            variety='',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=CropSpecies.objects.create(name=f'{species_name} link-test'),
            created_by=other_user,
            **values,
        )

    def test_create_with_link_public_crop_creates_the_crop_already_linked(self):
        entry = self._foreign_general_entry(
            'Fenchel',
            growth_duration_days=80,
            harvest_duration_days=30,
            cultivation_type='pre_cultivation',
            cultivation_types=['pre_cultivation'],
        )

        response = self.client.post('/openfarmplanner/api/crops/', {
            'name': 'Fenchel',
            'growth_duration_days': 80,
            'harvest_duration_days': 30,
            'link_public_crop': entry.id,
        }, format='json')

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        crop = Crop.objects.get(pk=response.data['id'])
        self.assertEqual(crop.source_public_crop_id, entry.id)
        self.assertEqual(crop.source_public_version, entry.version)
        self.assertEqual(crop.crop_species_id, entry.crop_species_id)
        self.assertEqual(crop.origin_type, Crop.ORIGIN_IMPORTED)
        self.assertFalse(crop.is_modified_from_source)
        self.assertNotIn('link_public_crop', response.data)

    def test_create_with_link_public_crop_keeps_own_values_as_local_changes(self):
        entry = self._foreign_general_entry('Pastinake', growth_duration_days=120)

        response = self.client.post('/openfarmplanner/api/crops/', {
            'name': 'Pastinake',
            'growth_duration_days': 100,
            'link_public_crop': entry.id,
        }, format='json')

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        crop = Crop.objects.get(pk=response.data['id'])
        # The user's own value wins and is never overwritten by the link; with
        # the entry's version as baseline it reads as a change to contribute.
        self.assertEqual(crop.growth_duration_days, 100)
        self.assertEqual(crop.source_public_version, entry.version)
        self.assertTrue(crop.is_modified_from_source)

    def test_create_with_link_public_crop_matches_an_entry_with_a_unit_only_seed_rate(self):
        # Regression: the form drops a seed_rate_unit without a seed rate on
        # save, and a sowing depth of 1.5 cm must survive the round trip; both
        # made a freshly linked crop offer "Bibliothek aktualisieren" at once.
        entry = self._foreign_general_entry(
            'Schwarzwurzel',
            cultivation_type='direct_sowing',
            cultivation_types=['direct_sowing'],
            sowing_depth_m=0.015,
            seed_rate_unit='g_per_m2',
        )

        response = self.client.post('/openfarmplanner/api/crops/', {
            'name': 'Schwarzwurzel',
            'cultivation_type': 'direct_sowing',
            'cultivation_types': ['direct_sowing'],
            'sowing_depth_cm': 1.5,
            'seed_rate_unit': None,
            'link_public_crop': entry.id,
        }, format='json')

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        crop = Crop.objects.get(pk=response.data['id'])
        self.assertFalse(crop.is_modified_from_source)
        self.assertEqual(public_crop_update_changes(crop), [])

    def test_create_with_unpublished_link_public_crop_is_rejected_without_creating(self):
        entry = self._foreign_general_entry('Rucola')
        entry.status = PublicCrop.STATUS_REMOVED
        entry.save(update_fields=['status'])

        response = self.client.post('/openfarmplanner/api/crops/', {
            'name': 'Rucola',
            'link_public_crop': entry.id,
        }, format='json')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('link_public_crop', response.data)
        self.assertFalse(Crop.objects.filter(project=self.project, name='Rucola').exists())

    def test_update_rejects_link_public_crop(self):
        entry = self._foreign_general_entry('Mangold')
        crop = Crop.objects.create(name='Mangold', variety='', project=self.project)

        response = self.client.patch(
            f'/openfarmplanner/api/crops/{crop.id}/', {'link_public_crop': entry.id}, format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        crop.refresh_from_db()
        self.assertIsNone(crop.source_public_crop_id)

    def test_create_with_link_public_crop_still_reports_a_name_conflict(self):
        entry = self._foreign_general_entry('Lauch')
        Crop.objects.create(name='Lauch', variety='', project=self.project)

        response = self.client.post('/openfarmplanner/api/crops/', {
            'name': 'Lauch',
            'link_public_crop': entry.id,
        }, format='json')

        self.assertEqual(response.data.get('code'), 'crop_name_conflict')
        self.assertEqual(Crop.objects.filter(project=self.project, name='Lauch').count(), 1)

    def test_link_public_crop_records_the_entry_version_when_content_already_matches(self):
        # The complementary case: nothing diverges, so the link is already
        # fully in sync and must not falsely report a pending pull update.
        other_user = User.objects.create_user(
            username='matching-library-user', email='matching-library@example.com', password='testpass', is_active=True,
        )
        species = CropSpecies.objects.create(name='Sellerie')
        foreign_entry = PublicCrop.objects.create(
            name='Sellerie',
            variety='',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=species,
            created_by=other_user,
            growth_duration_days=80,
            harvest_duration_days=100,
        )
        own_kultur = Crop.objects.create(
            name='Sellerie',
            variety='',
            growth_duration_days=80,
            harvest_duration_days=100,
            project=self.project,
        )

        response = self.client.post(
            f'/openfarmplanner/api/crops/{own_kultur.id}/link-public-crop/',
            {'public_crop_id': foreign_entry.id},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        own_kultur.refresh_from_db()
        self.assertEqual(own_kultur.source_public_version, foreign_entry.version)
        update_response = self.client.get(f'/openfarmplanner/api/crops/{own_kultur.id}/public-update/')
        self.assertEqual(update_response.status_code, status.HTTP_200_OK)
        self.assertFalse(update_response.data['available'])

    def test_link_public_crop_rejects_entry_that_is_not_published(self):
        species = CropSpecies.objects.create(name='Beetroot')
        draft_entry = PublicCrop.objects.create(
            name='Rote Bete',
            variety='',
            status=PublicCrop.STATUS_DRAFT,
            crop_species=species,
        )
        own_kultur = Crop.objects.create(name='Rote Bete', variety='', project=self.project)

        response = self.client.post(
            f'/openfarmplanner/api/crops/{own_kultur.id}/link-public-crop/',
            {'public_crop_id': draft_entry.id},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)
        own_kultur.refresh_from_db()
        self.assertIsNone(own_kultur.source_public_crop_id)
        self.assertEqual(own_kultur.origin_type, Crop.ORIGIN_MANUAL)

    def test_publish_preview_reports_stale_general_crop_notice(self):
        general = PublicCrop.objects.create(
            name='Lettuce',
            variety='',
            status='published',
            crop_species=self.species,
            created_by=self.user,
            growth_duration_days=10,
            harvest_duration_days=10,
        )
        PublicCrop.objects.filter(pk=general.pk).update(updated_at=timezone.now() - timedelta(days=800))

        response = self.client.get(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/preview/',
            {'crop_species_id': self.species.id, 'original_language_code': 'en'},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        notice = response.data['general_crop_notice']
        self.assertIsNotNone(notice)
        self.assertEqual(notice['public_crop_id'], general.id)
        self.assertTrue(notice['is_stale'])
        self.assertFalse(notice['is_incomplete'])

    def test_publish_preview_reports_incomplete_general_crop_notice(self):
        general = PublicCrop.objects.create(
            name='Lettuce',
            variety='',
            status='published',
            crop_species=self.species,
            created_by=self.user,
            growth_duration_days=None,
            harvest_duration_days=None,
        )

        response = self.client.get(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/preview/',
            {'crop_species_id': self.species.id, 'original_language_code': 'en'},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        notice = response.data['general_crop_notice']
        self.assertIsNotNone(notice)
        self.assertEqual(notice['public_crop_id'], general.id)
        self.assertTrue(notice['is_incomplete'])
        self.assertFalse(notice['is_stale'])

    def test_publish_preview_reports_no_general_crop_notice_when_up_to_date(self):
        PublicCrop.objects.create(
            name='Lettuce',
            variety='',
            status='published',
            crop_species=self.species,
            created_by=self.user,
            growth_duration_days=50,
            harvest_duration_days=20,
        )

        response = self.client.get(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/preview/',
            {'crop_species_id': self.species.id, 'original_language_code': 'en'},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIsNone(response.data['general_crop_notice'])

    def test_publish_preview_reports_no_general_crop_notice_when_no_general_entry_exists(self):
        response = self.client.get(
            f'/openfarmplanner/api/crops/{self.crop.id}/publish-public/preview/',
            {'crop_species_id': self.species.id, 'original_language_code': 'en'},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIsNone(response.data['general_crop_notice'])

    def test_public_crop_list_filters_by_crop_species(self):
        other_species = CropSpecies.objects.create(name='Carrot')
        PublicCrop.objects.create(
            name='Lettuce', variety='Bijella', status='published',
            crop_species=self.species, created_by=self.user,
        )
        PublicCrop.objects.create(
            name='Carrot', variety='Mokum', status='published',
            crop_species=other_species, created_by=self.user,
        )

        response = self.client.get('/openfarmplanner/api/public-crops/', {'crop_species': self.species.id})

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        names = [item['variety'] for item in response.data['results']]
        self.assertEqual(names, ['Bijella'])

    def test_public_crop_api_hides_entries_under_rejected_species(self):
        rejected_species = CropSpecies.objects.create(
            name='Rejected bean', status=CropSpecies.STATUS_REJECTED,
        )
        hidden = PublicCrop.objects.create(
            name='Rejected bean', variety='Test', status='published',
            crop_species=rejected_species, created_by=self.user,
        )
        visible = PublicCrop.objects.create(
            name='Lettuce', variety='Bijella', status='published',
            crop_species=self.species, created_by=self.user,
        )

        list_response = self.client.get('/openfarmplanner/api/public-crops/')
        detail_response = self.client.get(f'/openfarmplanner/api/public-crops/{hidden.id}/')

        self.assertEqual(list_response.status_code, status.HTTP_200_OK)
        ids = {item['id'] for item in list_response.data['results']}
        self.assertIn(visible.id, ids)
        self.assertNotIn(hidden.id, ids)
        self.assertEqual(detail_response.status_code, status.HTTP_404_NOT_FOUND)

    def test_initial_link_pins_local_values_atomically_and_updates_respect_them(self):
        general = Crop.objects.create(project=self.project, name='Pinned synthetic tomato',
                                      growth_duration_days=90, notes='Private synthetic notes')
        entry = PublicCrop.objects.create(name=general.name, variety='', status='published',
                                         created_by=self.user, growth_duration_days=80,
                                         notes='Library notes')
        response = self.client.post(f'/openfarmplanner/api/crops/{general.pk}/link-public-crop/', {
            'public_crop_id': entry.pk, 'base_version': entry.version,
            'pull_fields': ['growth_duration_pre_cultivation_days'], 'pin_fields': ['notes'],
        }, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        general.refresh_from_db()
        self.assertEqual(general.library_pinned_fields, ['notes'])
        self.assertEqual(general.growth_duration_days, 80)
        self.assertEqual(general.notes, 'Private synthetic notes')
        self.assertFalse(general.is_modified_from_source)
        entry.refresh_from_db()
        self.assertEqual(entry.notes, 'Library notes')
        self.assertFalse(PublicCropChangeProposal.objects.filter(public_crop=entry).exists())
        self.assertFalse(DocumentConsent.objects.filter(
            user=self.user, document=DocumentConsent.DOCUMENT_PUBLIC_LIBRARY,
        ).exists())
        entry.notes = 'Later library notes'
        entry.version += 1
        entry.save()
        general.refresh_from_db()
        self.assertFalse(has_pending_public_crop_update(general, entry))
        response = self.client.post(f'/openfarmplanner/api/public-crops/{entry.pk}/import/', {
            'mode': 'update', 'base_version': entry.version,
        }, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        general.refresh_from_db()
        self.assertEqual(general.notes, 'Private synthetic notes')
        self.assertEqual(general.library_pinned_fields, ['notes'])

    def test_initial_link_rejects_invalid_and_overlapping_pins_without_mutation(self):
        general = Crop.objects.create(project=self.project, name='Invalid pin synthetic tomato')
        entry = PublicCrop.objects.create(name=general.name, variety='', status='published',
                                         created_by=self.user, growth_duration_days=80)
        for fields in (['name'], ['growth_duration_days'], ['unknown_field']):
            response = self.client.post(f'/openfarmplanner/api/crops/{general.pk}/link-public-crop/', {
                'public_crop_id': entry.pk, 'pull_fields': [], 'pin_fields': fields,
            }, format='json')
            self.assertEqual(response.status_code, 400, response.data)
            general.refresh_from_db()
            self.assertIsNone(general.source_public_crop_id)
            self.assertEqual(general.library_pinned_fields, [])
        general.growth_duration_days = 90
        general.save()
        response = self.client.post(f'/openfarmplanner/api/crops/{general.pk}/link-public-crop/', {
            'public_crop_id': entry.pk, 'pull_fields': ['growth_duration_days'],
            'pin_fields': ['growth_duration_days'],
        }, format='json')
        self.assertEqual(response.status_code, 400)
        general.refresh_from_db()
        self.assertIsNone(general.source_public_crop_id)
        self.assertEqual(general.growth_duration_days, 90)

    def _copy_library_values(self, crop, entry, fields=None, **overrides):
        return self.client.post(
            f'/openfarmplanner/api/crops/{crop.pk}/copy-public-crop/', {
                'public_crop_id': entry.pk, 'base_version': entry.version,
                'expected_updated_at': crop.updated_at.isoformat(),
                'pull_fields': fields if fields is not None else ['growth_duration_days'],
                **overrides,
            }, format='json',
        )

    def test_one_time_copy_preserves_twelve_varieties_plans_and_private_values(self):
        from datetime import date

        from farm.models import PlantingPlan

        species = CropSpecies.objects.create(name='One-time Tomato')
        general = Crop.objects.create(
            project=self.project, name=species.name, crop_species=species,
            growth_duration_days=90, notes='Private notes',
        )
        varieties = [Crop.objects.create(
            project=self.project, name=general.name, crop_species=species,
            variety=f'Variety {index}', growth_duration_days=40 if index == 0 else None,
        ) for index in range(12)]
        plans = [PlantingPlan.objects.create(
            project=self.project, crop=variety, planting_date=date(2026, 4, 1),
        ) for variety in varieties]
        entry = PublicCrop.objects.create(
            name=species.name, crop_species=species, status='published', created_by=self.user,
            growth_duration_days=110, notes='Library notes',
        )
        response = self._copy_library_values(general, entry)
        self.assertEqual(response.status_code, 200, response.data)
        general.refresh_from_db()
        self.assertEqual(general.growth_duration_days, 110)
        self.assertEqual(general.notes, 'Private notes')
        self.assertIsNone(general.source_public_crop_id)
        self.assertIsNone(general.source_public_version)
        self.assertIsNone(general.rejected_public_version)
        self.assertEqual(general.library_pinned_fields, [])
        self.assertEqual(general.derived_from_public_crop_id, entry.pk)
        self.assertTrue(general.is_modified_from_source)
        self.assertEqual(
            Crop.objects.filter(project=self.project, crop_species=species).count(), 13,
        )
        self.assertEqual(list(PlantingPlan.objects.filter(pk__in=[p.pk for p in plans])
                              .order_by('pk').values_list('crop_id', flat=True)),
                         [v.pk for v in varieties])
        for index, variety in enumerate(varieties):
            variety.refresh_from_db()
            self.assertIsNone(variety.source_public_crop_id)
            self.assertEqual(variety.growth_duration_days, 40 if index == 0 else None)
        entry.refresh_from_db()
        self.assertEqual((entry.version, entry.notes), (1, 'Library notes'))
        self.assertFalse(PublicCropChangeProposal.objects.filter(public_crop=entry).exists())
        revision = EntityRevision.objects.filter(
            project=self.project, entity_type='crop', object_id=general.pk,
        ).latest('id')
        self.assertIsNone(revision.snapshot['source_public_crop_id'])
        self.assertEqual(revision.snapshot['derived_from_public_crop_id'], entry.pk)
        PublicCrop.objects.filter(pk=entry.pk).update(
            version=2, growth_duration_pre_cultivation_days=120,
        )
        general.refresh_from_db()
        self.assertFalse(has_pending_public_crop_update(general))
        self.assertFalse(self.client.get(f'/openfarmplanner/api/crops/{general.pk}/')
                         .data['public_update_available'])

    def test_auto_import_refuses_a_variety_match_created_after_preview(self):
        entry = PublicCrop.objects.create(
            name='Carrot', variety='Direct import variety', crop_species=self.species,
            status='published', created_by=self.user, growth_duration_days=45,
        )
        url = f'/openfarmplanner/api/public-crops/{entry.pk}/'
        self.assertEqual(self.client.get(url + 'import-preview/').data['candidates'], [])
        local = Crop.objects.create(
            project=self.project, name='Carrot', variety=entry.variety,
            crop_species=self.species, growth_duration_days=91, notes='Private local value',
        )
        before_count = Crop.objects.filter(project=self.project).count()
        response = self.client.post(url + 'import/', {
            'link_to_library': True, 'base_version': entry.version,
            'expected_project_id': self.project.pk,
        }, format='json')
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(response.data['code'], 'existing_crop_requires_link')
        self.assertEqual(Crop.objects.filter(project=self.project).count(), before_count)
        local.refresh_from_db()
        self.assertIsNone(local.source_public_crop_id)
        self.assertEqual((local.growth_duration_days, local.notes), (91, 'Private local value'))
        entry.refresh_from_db()
        self.assertEqual((entry.growth_duration_days, entry.version), (45, 1))
        self.assertFalse(PublicCropChangeProposal.objects.filter(public_crop=entry).exists())

    def test_direct_linked_import_is_idempotent_and_unlink_keeps_the_crop(self):
        author = User.objects.create_user(username='direct-library-author', is_active=True)
        species = CropSpecies.objects.create(name='Direct Carrot')
        entry = PublicCrop.objects.create(
            name='Direct Carrot', crop_species=species, status='published',
            created_by=author, growth_duration_days=45, notes='Shared library text',
        )
        public_count = PublicCrop.objects.count()
        consent_count = DocumentConsent.objects.count()
        url = f'/openfarmplanner/api/public-crops/{entry.pk}/import/'
        payload = {'link_to_library': True, 'base_version': entry.version,
                   'expected_project_id': self.project.pk}
        first = self.client.post(url, payload, format='json')
        self.assertEqual(first.status_code, 201, first.data)
        crop_id = first.data['crop']['id']
        self.assertEqual(first.data['crop']['source_public_crop'], entry.pk)
        self.assertFalse(first.data['crop']['public_update_available'])
        self.assertFalse(first.data['crop']['is_modified_from_source'])
        repeated = self.client.post(url, payload, format='json')
        self.assertEqual(repeated.status_code, 200, repeated.data)
        self.assertEqual(repeated.data['crop']['id'], crop_id)
        self.assertEqual(repeated.data['operation'], 'unchanged')
        self.assertEqual(Crop.objects.filter(project=self.project, crop_species=species).count(), 1)
        unlinked = self.client.post(
            f'/openfarmplanner/api/crops/{crop_id}/unlink-public-crop/', {}, format='json',
        )
        self.assertEqual(unlinked.status_code, 200, unlinked.data)
        crop = Crop.objects.get(pk=crop_id)
        self.assertIsNone(crop.source_public_crop_id)
        self.assertEqual(crop.derived_from_public_crop_id, entry.pk)
        self.assertEqual((crop.growth_duration_days, crop.notes), (45, 'Shared library text'))
        entry.refresh_from_db()
        self.assertEqual((entry.version, entry.notes), (1, 'Shared library text'))
        self.assertEqual(PublicCrop.objects.count(), public_count)
        self.assertEqual(DocumentConsent.objects.count(), consent_count)
        self.assertFalse(PublicCropChangeProposal.objects.filter(public_crop=entry).exists())

    def test_failed_direct_import_rolls_back_creation(self):
        from unittest.mock import patch

        from rest_framework.exceptions import ValidationError

        entry = PublicCrop.objects.create(
            name='Atomic direct import', status='published', growth_duration_days=45,
        )
        before = (Crop.objects.count(), EntityRevision.objects.count(), PublicCrop.objects.count())
        with patch('farm.services.public_crops._ensure_local_general_crop',
                   side_effect=ValidationError('Synthetic import validation failure')):
            response = self.client.post(
                f'/openfarmplanner/api/public-crops/{entry.pk}/import/',
                {'link_to_library': True, 'base_version': entry.version,
                 'expected_project_id': self.project.pk}, format='json',
            )
        self.assertEqual(response.status_code, 400, response.data)
        self.assertEqual(
            (Crop.objects.count(), EntityRevision.objects.count(), PublicCrop.objects.count()), before,
        )

    def test_one_time_copy_requires_fresh_confirmation_and_rejects_pins(self):
        crop = Crop.objects.create(
            project=self.project, name='Confirmed copy', growth_duration_days=90,
        )
        entry = PublicCrop.objects.create(name=crop.name, status='published', created_by=self.user,
                                         growth_duration_days=110)
        for overrides in (
            {'expected_updated_at': 'stale'}, {'base_version': 0}, {'base_version': None},
            {'expected_updated_at': None}, {'pin_fields': ['notes']},
            {'pull_fields': ['source_public_crop']},
        ):
            with self.subTest(overrides=overrides):
                result = self._copy_library_values(crop, entry, **overrides)
                self.assertIn(result.status_code, (400, 409), result.data)
                crop.refresh_from_db()
                self.assertEqual(crop.growth_duration_days, 90)
                self.assertIsNone(crop.derived_from_public_crop_id)
        result = self._copy_library_values(crop, entry)
        self.assertEqual(result.status_code, 200, result.data)
        repeated = self._copy_library_values(crop, entry)
        self.assertEqual(repeated.status_code, 409, repeated.data)

    def test_one_time_copy_never_removes_or_replaces_an_existing_link(self):
        entry = PublicCrop.objects.create(
            name='Existing link', status='published', created_by=self.user,
                                         growth_duration_days=110)
        crop = Crop.objects.create(project=self.project, name=entry.name, source_public_crop=entry,
                                   source_public_version=1, growth_duration_days=90)
        other = PublicCrop.objects.create(
            name='Another entry', status='published', created_by=self.user,
        )
        for source in (entry, other):
            response = self._copy_library_values(crop, source)
            self.assertEqual(response.status_code, 409, response.data)
            crop.refresh_from_db()
            self.assertEqual(crop.source_public_crop_id, entry.pk)
            self.assertEqual(crop.growth_duration_days, 90)
        response = self.client.post(f'/openfarmplanner/api/public-crops/{entry.pk}/import/', {
            'link_to_library': False, 'base_version': entry.version,
        }, format='json')
        self.assertEqual(response.status_code, 409, response.data)

    def test_new_one_time_import_keeps_provenance_without_subscription(self):
        species = CropSpecies.objects.create(name='New one-time species')
        entry = PublicCrop.objects.create(name=species.name, crop_species=species,
                                         status='published', created_by=self.user,
                                         growth_duration_days=110)
        url = f'/openfarmplanner/api/public-crops/{entry.pk}/import/'
        response = self.client.post(
            url, {'link_to_library': False, 'base_version': 1}, format='json',
        )
        self.assertEqual(response.status_code, 201, response.data)
        crop = Crop.objects.get(pk=response.data['crop']['id'])
        self.assertEqual(crop.derived_from_public_crop_id, entry.pk)
        self.assertIsNone(crop.source_public_crop_id)
        self.assertIsNone(crop.source_public_version)
        self.assertEqual(crop.library_pinned_fields, [])
        PublicCrop.objects.filter(pk=entry.pk).update(
            version=2, growth_duration_pre_cultivation_days=120,
        )
        crop.refresh_from_db()
        self.assertFalse(has_pending_public_crop_update(crop))
        repeated = self.client.post(
            url, {'link_to_library': False, 'base_version': 2}, format='json',
        )
        self.assertEqual(repeated.status_code, 409, repeated.data)
        self.assertEqual(
            Crop.objects.filter(project=self.project, crop_species=species).count(), 1,
        )

    def test_one_time_variety_import_does_not_link_its_implicit_general(self):
        species = CropSpecies.objects.create(name='New one-time variety species')
        PublicCrop.objects.create(name=species.name, crop_species=species,
                                  status='published', created_by=self.user)
        entry = PublicCrop.objects.create(name=species.name, crop_species=species, variety='Roma',
                                         status='published', created_by=self.user)
        response = self.client.post(f'/openfarmplanner/api/public-crops/{entry.pk}/import/', {
            'link_to_library': False, 'base_version': 1,
        }, format='json')
        self.assertEqual(response.status_code, 201, response.data)
        rows = Crop.objects.filter(project=self.project, crop_species=species)
        self.assertEqual(rows.count(), 2)
        self.assertFalse(rows.filter(source_public_crop__isnull=False).exists())
        self.assertFalse(rows.filter(derived_from_public_crop__isnull=True).exists())

    def test_one_time_copy_keeps_duplicate_guard_and_rolls_back_invalid_values(self):
        from unittest.mock import patch

        species = CropSpecies.objects.create(name='Guarded copy species')
        existing = Crop.objects.create(
            project=self.project, name=species.name, crop_species=species,
        )
        target = Crop.objects.create(project=self.project, name='Unclassified target')
        entry = PublicCrop.objects.create(name=species.name, crop_species=species,
                                         status='published', created_by=self.user)
        response = self._copy_library_values(target, entry)
        self.assertEqual(response.status_code, 409, response.data)
        target.refresh_from_db()
        self.assertIsNone(target.crop_species_id)
        with patch('farm.services.public_crops.crop_specific_property_errors',
                   return_value={'specific_properties': 'Invalid property combination.'}):
            response = self._copy_library_values(existing, entry, fields=[])
        self.assertEqual(response.status_code, 400, response.data)
        existing.refresh_from_db()
        self.assertIsNone(existing.derived_from_public_crop_id)
        self.assertIsNone(existing.source_public_crop_id)


    def test_one_time_copy_is_project_scoped_and_unavailable_to_tokens(self):
        from farm.models import ProjectApiToken

        other = Project.objects.create(name='Foreign copy', slug='foreign-copy')
        target = Crop.objects.create(project=other, name='Private foreign crop')
        entry = PublicCrop.objects.create(
            name='Copy source', status='published', created_by=self.user,
        )
        self.assertEqual(self._copy_library_values(target, entry, fields=[]).status_code, 404)
        _token, raw_token = ProjectApiToken.create_token(
            user=self.user, project=self.project, name='Copy token', scope='delete',
        )
        client = APIClient()
        response = client.post(f'/openfarmplanner/api/crops/{self.crop.pk}/copy-public-crop/', {
            'public_crop_id': entry.pk, 'pull_fields': [], 'base_version': entry.version,
            'expected_updated_at': self.crop.updated_at.isoformat(),
        }, format='json', HTTP_AUTHORIZATION=f'Bearer {raw_token}')
        self.assertEqual(response.status_code, 403, response.data)
        self.crop.refresh_from_db()
        self.assertIsNone(self.crop.derived_from_public_crop_id)

    def test_one_time_new_import_refuses_stale_or_invalid_confirmation(self):
        entry = PublicCrop.objects.create(
            name='Fresh new source', status='published', created_by=self.user, version=2,
        )
        before = Crop.objects.filter(project=self.project).count()
        for data in (
            {'link_to_library': False}, {'link_to_library': False, 'base_version': 1},
            {'link_to_library': True, 'base_version': 1},
            {'link_to_library': 'false', 'base_version': 2},
        ):
            with self.subTest(data=data):
                result = self.client.post(
                    f'/openfarmplanner/api/public-crops/{entry.pk}/import/', data, format='json',
                )
                self.assertIn(result.status_code, (400, 409), result.data)
                self.assertEqual(Crop.objects.filter(project=self.project).count(), before)

    def test_one_time_new_import_rejects_a_project_switch_before_writing(self):
        entry = PublicCrop.objects.create(
            name='Project-bound source', status='published', created_by=self.user,
        )
        other = Project.objects.create(name='Other import project', slug='other-library-copy')
        ProjectMembership.objects.create(project=other, user=self.user, role='admin')
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(other.pk)
        result = self.client.post(f'/openfarmplanner/api/public-crops/{entry.pk}/import/', {
            'link_to_library': False, 'base_version': entry.version,
            'expected_project_id': self.project.pk,
        }, format='json')
        self.assertEqual(result.status_code, 409, result.data)
        self.assertEqual(result.data['code'], 'public_crop_import_project_changed')
        self.assertFalse(Crop.objects.filter(project=other).exists())
        self.assertFalse(Crop.objects.filter(project=self.project, name=entry.name).exists())

    def test_unclassified_manual_general_import_requires_choice_and_preserves_references(self):
        from farm.history.project_restore import capture_project_state, record_project_checkpoint
        from farm.models import PlantingPlan

        for establish_link in (False, True):
            with self.subTest(establish_link=establish_link):
                name = f'Synthetic manual general {establish_link}'
                species = CropSpecies.objects.create(name=name)
                general = Crop.objects.create(
                    project=self.project, name=name, growth_duration_days=90, notes='Private notes',
                )
                varieties = [Crop.objects.create(
                    project=self.project, name=name, variety=f'Private variety {index}',
                    notes=f'Private variety note {index}',
                ) for index in range(2)]
                plans = [PlantingPlan.objects.create(
                    project=self.project, crop=crop, notes='Preserved plan reference',
                ) for crop in [general, *varieties]]
                record_project_checkpoint(self.project, capture_project_state(self.project))
                references = [(plan.pk, plan.crop_id, plan.notes) for plan in plans]
                entry = PublicCrop.objects.create(
                    name=name, crop_species=species, status='published', created_by=self.user,
                    growth_duration_days=110, notes='Library notes',
                )
                url = f'/openfarmplanner/api/public-crops/{entry.pk}/'
                count = Crop.objects.filter(project=self.project).count()
                preview = self.client.get(url + 'import-preview/')
                self.assertEqual(preview.status_code, 200, preview.data)
                self.assertEqual(preview.data['candidates'], [{
                    'id': general.pk, 'name': name, 'crop_display_name': name, 'variety': '',
                    'source_public_crop': None, 'species_match': False,
                    'match_type': 'official_name',
                }])
                response = self.client.post(url + 'import/', {
                    'base_version': entry.version, 'expected_project_id': self.project.pk,
                }, format='json')
                self.assertEqual(response.status_code, 409, response.data)
                self.assertEqual(response.data['code'], 'existing_crop_requires_link')
                general.refresh_from_db()
                self.assertIsNone(general.crop_species_id)
                if establish_link:
                    response = self.client.post(
                        f'/openfarmplanner/api/crops/{general.pk}/link-public-crop/', {
                            'public_crop_id': entry.pk, 'pull_fields': [GROWTH_FIELD],
                            'base_version': entry.version,
                            'expected_updated_at': general.updated_at.isoformat(),
                        }, format='json',
                    )
                else:
                    response = self._copy_library_values(general, entry)
                self.assertEqual(response.status_code, 200, response.data)
                general.refresh_from_db()
                self.assertEqual(
                    (general.growth_duration_days, general.notes), (110, 'Private notes'),
                )
                self.assertEqual(general.crop_species_id, species.pk)
                self.assertEqual(
                    general.source_public_crop_id, entry.pk if establish_link else None,
                )
                self.assertEqual(Crop.objects.filter(project=self.project).count(), count)
                self.assertEqual(
                    list(PlantingPlan.objects.filter(pk__in=[p.pk for p in plans])
                         .order_by('pk').values_list('pk', 'crop_id', 'notes')), references,
                )
                for crop in varieties:
                    crop.refresh_from_db()
                    self.assertIsNone(crop.source_public_crop_id)
                    self.assertTrue(crop.notes.startswith('Private variety note'))
                entry.refresh_from_db()
                self.assertEqual((entry.version, entry.notes), (1, 'Library notes'))
                self.assertFalse(PublicCropChangeProposal.objects.filter(public_crop=entry).exists())

    def test_general_import_requires_explicit_link_and_preserves_twelve_varieties(self):
        species = CropSpecies.objects.create(name='Synthetic Tomato')
        general = Crop.objects.create(project=self.project, name=species.name, crop_species=species,
                                      variety='', growth_duration_days=90, notes='Private notes')
        varieties = [Crop.objects.create(project=self.project, name=general.name,
                                        crop_species=species, variety=f'Variety {index}')
                     for index in range(12)]
        entry = PublicCrop.objects.create(name=general.name, crop_species=species, variety='',
                                         status='published', created_by=self.user,
                                         growth_duration_days=110, notes='Library notes')
        url = f'/openfarmplanner/api/public-crops/{entry.pk}/import/'
        for mode in ('auto', 'new', 'update'):
            result = self.client.post(url, {'mode': mode}, format='json')
            self.assertEqual(result.status_code, 409)
            self.assertEqual(result.data['code'], 'existing_crop_requires_link')
        preview = self.client.get(f'/openfarmplanner/api/public-crops/{entry.pk}/import-preview/')
        self.assertEqual([row['id'] for row in preview.data['candidates']], [general.pk])
        result = self.client.post(f'/openfarmplanner/api/crops/{general.pk}/link-public-crop/',
                                  {'public_crop_id': entry.pk, 'pull_fields': [GROWTH_FIELD],
                                   'base_version': entry.version}, format='json')
        self.assertEqual(result.status_code, 200, result.data)
        general.refresh_from_db()
        self.assertEqual(general.growth_duration_days, 110)
        self.assertEqual(general.notes, 'Private notes')
        self.assertEqual(Crop.objects.filter(project=self.project, crop_species=species).count(), 13)
        self.assertEqual(list(Crop.objects.filter(pk__in=[v.pk for v in varieties]).values_list(
            'source_public_crop_id', flat=True)), [None] * 12)
        entry.refresh_from_db()
        self.assertEqual(entry.notes, 'Library notes')
        self.assertFalse(PublicCropChangeProposal.objects.filter(public_crop=entry).exists())
        duplicate = self.client.post(url, {'mode': 'new'}, format='json')
        self.assertEqual(duplicate.status_code, 409)

    def test_link_refuses_stale_version_and_existing_link_without_changes(self):
        general = Crop.objects.create(project=self.project, name='Synthetic stale tomato', variety='')
        entry = PublicCrop.objects.create(name=general.name, variety='', status='published',
                                         created_by=self.user, growth_duration_days=110)
        url = f'/openfarmplanner/api/crops/{general.pk}/link-public-crop/'
        response = self.client.post(url, {'public_crop_id': entry.pk, 'base_version': entry.version + 1,
                                         'pull_fields': [GROWTH_FIELD]}, format='json')
        self.assertEqual(response.status_code, 409)
        general.refresh_from_db()
        self.assertIsNone(general.source_public_crop_id)
        self.assertIsNone(general.growth_duration_days)
        before_edit = general.updated_at.isoformat()
        general.notes = 'Concurrent private edit'
        general.save()
        response = self.client.post(url, {'public_crop_id': entry.pk, 'base_version': entry.version,
                                         'expected_updated_at': before_edit,
                                         'pull_fields': [GROWTH_FIELD]}, format='json')
        self.assertEqual(response.status_code, 409)
        general.refresh_from_db()
        self.assertIsNone(general.source_public_crop_id)
        self.assertEqual(general.notes, 'Concurrent private edit')

    def test_initial_link_rejects_companion_changes_after_preview(self):
        species = CropSpecies.objects.create(name='Stale companion tomato')
        neighbour_species = CropSpecies.objects.create(name='Stale companion cabbage')
        crop = Crop.objects.create(project=self.project, name=species.name, crop_species=species)
        neighbour = Crop.objects.create(
            project=self.project, name=neighbour_species.name, crop_species=neighbour_species,
        )
        entry = PublicCrop.objects.create(
            name=species.name, crop_species=species, status='published', created_by=self.user,
        )
        for action in ('create', 'update', 'delete'):
            with self.subTest(action=action):
                crop.refresh_from_db()
                neighbour.refresh_from_db()
                timestamp = crop.updated_at.isoformat()
                neighbour_timestamp = neighbour.updated_at
                relation_url = '/openfarmplanner/api/crop-companions/'
                if action == 'create':
                    response = self.client.post(relation_url, {
                        'crop': crop.pk, 'companion_crop': neighbour.pk, 'kind': 'good',
                    }, format='json')
                    self.assertEqual(response.status_code, 201, response.data)
                    relation_id = response.data['id']
                elif action == 'update':
                    response = self.client.patch(f'{relation_url}{relation_id}/', {
                        'kind': 'bad',
                    }, format='json')
                    self.assertEqual(response.status_code, 200, response.data)
                else:
                    response = self.client.delete(f'{relation_url}{relation_id}/')
                    self.assertEqual(response.status_code, 204)
                crop.refresh_from_db()
                neighbour.refresh_from_db()
                self.assertNotEqual(crop.updated_at.isoformat(), timestamp)
                self.assertNotEqual(neighbour.updated_at, neighbour_timestamp)
                response = self.client.post(
                    f'/openfarmplanner/api/crops/{crop.pk}/link-public-crop/', {
                        'public_crop_id': entry.pk, 'base_version': entry.version,
                        'expected_updated_at': timestamp, 'pull_fields': ['companions'],
                    }, format='json',
                )
                self.assertEqual(response.status_code, 409, response.data)
                crop.refresh_from_db()
                self.assertIsNone(crop.source_public_crop_id)
                if action != 'delete':
                    relation = CropCompanion.objects.get(pk=relation_id)
                    self.assertEqual(relation.kind, 'good' if action == 'create' else 'bad')

    def test_import_preview_query_count_is_constant_as_candidates_grow(self):
        species = CropSpecies.objects.create(name='Synthetic query tomato')
        entry = PublicCrop.objects.create(name=species.name, crop_species=species, variety='',
                                         status='published', created_by=self.user)
        Crop.objects.create(project=self.project, name='Query tomato', crop_species=species)
        url = f'/openfarmplanner/api/public-crops/{entry.pk}/import-preview/'
        with CaptureQueriesContext(connection) as initial:
            response = self.client.get(url)
        self.assertEqual(response.status_code, 200)
        for index in range(4):
            Crop.objects.create(project=self.project, name=f'Query tomato {index}', crop_species=species)
        with self.assertNumQueries(len(initial)):
            response = self.client.get(url)
        self.assertEqual(len(response.data['candidates']), 5)

    def test_import_preview_is_project_scoped_and_names_are_only_suggestions(self):
        species = CropSpecies.objects.create(name='Synthetic alias species')
        CropSpeciesTranslation.objects.create(species=species, language_code='en',
                                              common_name='Synthetic alias species', synonyms=['Alias tomato'])
        local = Crop.objects.create(project=self.project, name='Alias tomato', variety='')
        other = Project.objects.create(name='Other', slug='other-preview')
        Crop.objects.create(project=other, name='Alias tomato', crop_species=species, variety='')
        entry = PublicCrop.objects.create(name=species.name, crop_species=species, variety='',
                                         status='published', created_by=self.user)
        response = self.client.get(f'/openfarmplanner/api/public-crops/{entry.pk}/import-preview/')
        self.assertEqual([row['id'] for row in response.data['candidates']], [local.pk])
        self.assertEqual(response.data['candidates'][0]['match_type'], 'alias')
        self.assertFalse(response.data['candidates'][0]['species_match'])
        local.refresh_from_db()
        self.assertIsNone(local.source_public_crop_id)

    def test_import_preview_classifies_official_synonym_regional_and_scientific_matches(self):
        species = CropSpecies.objects.create(
            name='Synthetic Brokkoli 2841',
            scientific_name='Brassica oleracea synthetic 2841',
        )
        CropSpeciesTranslation.objects.create(
            species=species,
            language_code='de',
            common_name='Synthetic Brokkoli 2841',
            synonyms=['Synthetic Spargelkohl 2841'],
            regional_names={'austria': 'Synthetic Karfiolgruen 2841'},
        )
        CropSpeciesTranslation.objects.create(
            species=species,
            language_code='en',
            common_name='Synthetic Broccoli 2841',
        )
        CropSpeciesTranslation.objects.create(
            species=species,
            language_code='ja',
            common_name='Synthetic Unsupported 2841',
        )
        # Non-published species sharing the same name must not make it ambiguous.
        proposed = CropSpecies.objects.create(
            name='Synthetic Proposed Conflict 2841',
            status=CropSpecies.STATUS_PROPOSED,
        )
        CropSpeciesTranslation.objects.create(
            species=proposed,
            language_code='de',
            common_name='Synthetic Brokkoli 2841',
        )
        entry = PublicCrop.objects.create(
            name='Synthetic Brokkoli 2841',
            crop_species=species,
            variety='',
            status='published',
            created_by=self.user,
        )
        species_crop = Crop.objects.create(
            project=self.project, name='Own Classified', crop_species=species, variety='',
        )
        canonical_crop = Crop.objects.create(
            project=self.project, name='  synthetic brokkoli 2841 ', variety='',
        )
        english_crop = Crop.objects.create(
            project=self.project, name='Synthetic Broccoli 2841', variety='',
        )
        synonym_crop = Crop.objects.create(
            project=self.project, name='Synthetic Spargelkohl 2841', variety='',
        )
        regional_crop = Crop.objects.create(
            project=self.project, name='Synthetic Karfiolgruen 2841', variety='',
        )
        scientific_crop = Crop.objects.create(
            project=self.project, name='Brassica oleracea synthetic 2841', variety='',
        )
        unsupported_crop = Crop.objects.create(
            project=self.project, name='Synthetic Unsupported 2841', variety='',
        )

        response = self.client.get(
            f'/openfarmplanner/api/public-crops/{entry.pk}/import-preview/',
            HTTP_ACCEPT_LANGUAGE='de',
        )
        self.assertEqual(response.status_code, 200)
        by_id = {row['id']: row for row in response.data['candidates']}
        self.assertEqual(by_id[species_crop.pk]['match_type'], 'species')
        self.assertTrue(by_id[species_crop.pk]['species_match'])
        self.assertEqual(by_id[canonical_crop.pk]['match_type'], 'official_name')
        self.assertFalse(by_id[canonical_crop.pk]['species_match'])
        self.assertEqual(by_id[english_crop.pk]['match_type'], 'official_name')
        self.assertFalse(by_id[english_crop.pk]['species_match'])
        self.assertEqual(by_id[synonym_crop.pk]['match_type'], 'alias')
        self.assertEqual(by_id[regional_crop.pk]['match_type'], 'alias')
        self.assertEqual(by_id[scientific_crop.pk]['match_type'], 'alias')
        self.assertEqual(by_id[unsupported_crop.pk]['match_type'], 'alias')

        # Single import still requires explicit confirmation for an exact official-name match.
        other_project = Project.objects.create(name='Single Guard', slug='single-guard-2841')
        ProjectMembership.objects.create(
            user=self.user, project=other_project, role=ProjectMembership.ROLE_ADMIN,
        )
        Crop.objects.create(
            project=other_project, name='Synthetic Brokkoli 2841', variety='',
        )
        single = self.client.post(
            f'/openfarmplanner/api/public-crops/{entry.pk}/import/',
            {},
            format='json',
            HTTP_X_PROJECT_ID=str(other_project.pk),
        )
        self.assertEqual(single.status_code, 409)
        self.assertEqual(single.data['code'], 'existing_crop_requires_link')

    def test_import_preview_marks_official_name_ambiguous_when_another_species_resolves_it(self):
        primary = CropSpecies.objects.create(name='Synthetic Endivie 2841')
        CropSpeciesTranslation.objects.create(
            species=primary, language_code='de', common_name='Synthetic Endivie 2841',
        )
        CropSpeciesTranslation.objects.create(
            species=primary, language_code='en', common_name='Synthetic Endive 2841',
        )
        CropSpeciesTranslation.objects.create(
            species=primary, language_code='fr', common_name='Synthetic Chicoree 2841',
        )
        other = CropSpecies.objects.create(name='Synthetic Other Species 2841')
        CropSpeciesTranslation.objects.create(
            species=other,
            language_code='de',
            common_name='Synthetic Zichorie 2841',
            synonyms=['Synthetic Endivie 2841'],
            regional_names={'austria': 'Synthetic Endive 2841'},
        )
        CropSpeciesTranslation.objects.create(
            species=other,
            language_code='fr',
            common_name='Synthetic Chicoree 2841',
        )
        entry = PublicCrop.objects.create(
            name='Synthetic Endivie 2841',
            crop_species=primary,
            variety='',
            status='published',
            created_by=self.user,
        )
        via_synonym = Crop.objects.create(
            project=self.project, name='Synthetic Endivie 2841', variety='',
        )
        via_regional = Crop.objects.create(
            project=self.project, name='Synthetic Endive 2841', variety='',
        )
        via_common = Crop.objects.create(
            project=self.project, name='Synthetic Chicoree 2841', variety='',
        )

        response = self.client.get(
            f'/openfarmplanner/api/public-crops/{entry.pk}/import-preview/',
        )
        self.assertEqual(response.status_code, 200)
        by_id = {row['id']: row for row in response.data['candidates']}
        self.assertEqual(by_id[via_synonym.pk]['match_type'], 'ambiguous_name')
        self.assertEqual(by_id[via_regional.pk]['match_type'], 'ambiguous_name')
        self.assertEqual(by_id[via_common.pk]['match_type'], 'ambiguous_name')

        legacy_entry = PublicCrop.objects.create(
            name='Synthetic Legacy 2841',
            crop_species=None,
            variety='',
            status='published',
            created_by=self.user,
        )
        legacy_crop = Crop.objects.create(
            project=self.project, name='Synthetic Legacy 2841', variety='',
        )
        legacy_response = self.client.get(
            f'/openfarmplanner/api/public-crops/{legacy_entry.pk}/import-preview/',
        )
        self.assertEqual(legacy_response.status_code, 200)
        self.assertEqual(
            legacy_response.data['candidates'][0]['id'], legacy_crop.pk,
        )
        self.assertEqual(
            legacy_response.data['candidates'][0]['match_type'], 'ambiguous_name',
        )

    def test_import_preview_unclassified_query_count_is_constant_as_candidates_grow(self):
        species = CropSpecies.objects.create(name='Synthetic Const 2841')
        for code, common, synonyms, regional in (
            ('de', 'Synthetic Const 2841', ['Synthetic Alias 2841'], {'austria': 'Synthetic Reg'}),
            ('en', 'Synthetic Const En 2841', [], {}),
            ('fr', 'Synthetic Const Fr 2841', [], {}),
            ('es', 'Synthetic Const Es 2841', [], {}),
        ):
            CropSpeciesTranslation.objects.create(
                species=species,
                language_code=code,
                common_name=common,
                synonyms=synonyms,
                regional_names=regional,
            )
        entry = PublicCrop.objects.create(
            name=species.name,
            crop_species=species,
            variety='',
            status='published',
            created_by=self.user,
        )
        Crop.objects.create(project=self.project, name='Synthetic Const 2841', variety='')
        url = f'/openfarmplanner/api/public-crops/{entry.pk}/import-preview/'
        with CaptureQueriesContext(connection) as initial:
            response = self.client.get(url)
        self.assertEqual(response.status_code, 200)
        for name in (
            'Synthetic Const En 2841',
            'Synthetic Const Fr 2841',
            'Synthetic Const Es 2841',
            'Synthetic Alias 2841',
            'Synthetic Reg',
        ):
            Crop.objects.create(project=self.project, name=name, variety='')
        with self.assertNumQueries(len(initial)):
            response = self.client.get(url)
        self.assertEqual(len(response.data['candidates']), 6)
        match_types = {row['name']: row['match_type'] for row in response.data['candidates']}
        self.assertEqual(match_types['Synthetic Const 2841'], 'official_name')
        self.assertEqual(match_types['Synthetic Const En 2841'], 'official_name')
        self.assertEqual(match_types['Synthetic Alias 2841'], 'alias')
        self.assertEqual(match_types['Synthetic Reg'], 'alias')

    def test_import_preview_variety_match_type_and_batch_import_exact_name_with_varieties(self):
        import uuid

        species = CropSpecies.objects.create(name='Synthetic Brokkoli Batch 2841')
        CropSpeciesTranslation.objects.create(
            species=species,
            language_code='de',
            common_name='Synthetic Brokkoli Batch 2841',
            synonyms=['Synthetic Spargelkohl Batch 2841'],
        )
        parent = PublicCrop.objects.create(
            name=species.name,
            crop_species=species,
            variety='',
            growth_duration_days=80,
            harvest_duration_days=30,
            propagation_duration_days=28,
            notes='Library notes',
            status='published',
            created_by=self.user,
        )
        calabrese = PublicCrop.objects.create(
            name=species.name,
            crop_species=species,
            variety='Calabrese',
            growth_duration_days=75,
            status='published',
            created_by=self.user,
        )
        marathon = PublicCrop.objects.create(
            name=species.name,
            crop_species=species,
            variety='Marathon',
            growth_duration_days=85,
            status='published',
            created_by=self.user,
        )
        local_parent = Crop.objects.create(
            project=self.project,
            name=species.name,
            variety='',
            growth_duration_days=65,
            harvest_duration_days=21,
        )
        local_variety_synonym = Crop.objects.create(
            project=self.project,
            name='Synthetic Spargelkohl Batch 2841',
            variety='Calabrese',
        )
        var_preview = self.client.get(
            f'/openfarmplanner/api/public-crops/{calabrese.pk}/import-preview/',
        )
        self.assertEqual(var_preview.status_code, 200)
        self.assertEqual(var_preview.data['candidates'][0]['id'], local_variety_synonym.pk)
        self.assertEqual(var_preview.data['candidates'][0]['match_type'], 'alias')
        local_variety_synonym.delete()

        local_variety_official = Crop.objects.create(
            project=self.project,
            name=species.name,
            variety='Calabrese',
        )
        var_preview_official = self.client.get(
            f'/openfarmplanner/api/public-crops/{calabrese.pk}/import-preview/',
        )
        self.assertEqual(var_preview_official.status_code, 200)
        self.assertEqual(
            var_preview_official.data['candidates'][0]['id'], local_variety_official.pk,
        )
        self.assertEqual(
            var_preview_official.data['candidates'][0]['match_type'], 'official_name',
        )
        local_variety_official.delete()

        parent_preview = self.client.get(
            f'/openfarmplanner/api/public-crops/{parent.pk}/import-preview/',
        )
        self.assertEqual(parent_preview.status_code, 200)
        self.assertEqual(len(parent_preview.data['candidates']), 1)
        self.assertEqual(parent_preview.data['candidates'][0]['match_type'], 'official_name')

        batch = self.client.post(
            '/openfarmplanner/api/public-crops/import-batch/',
            {
                'expected_project_id': self.project.pk,
                'request_id': str(uuid.uuid4()),
                'groups': [{
                    'parent_id': parent.pk,
                    'decisions': [
                        {
                            'public_crop_id': parent.pk,
                            'base_version': parent.version,
                            'link_to_library': True,
                            'target_id': local_parent.pk,
                            'expected_updated_at': local_parent.updated_at.isoformat(),
                            'pull_fields': ['propagation_duration_days', 'notes'],
                            'pin_fields': ['growth_duration_days', 'harvest_duration_days'],
                        },
                        {
                            'public_crop_id': calabrese.pk,
                            'base_version': calabrese.version,
                            'link_to_library': True,
                        },
                        {
                            'public_crop_id': marathon.pk,
                            'base_version': marathon.version,
                            'link_to_library': True,
                        },
                    ],
                }],
            },
            format='json',
        )
        self.assertEqual(batch.status_code, 200, batch.data)
        self.assertEqual(
            [
                (item['public_crop_id'], item['operation'])
                for item in batch.data['groups'][0]['entries']
            ],
            [(parent.pk, 'linked'), (calabrese.pk, 'created'), (marathon.pk, 'created')],
        )
        local_parent.refresh_from_db()
        self.assertEqual(local_parent.source_public_crop_id, parent.pk)
        self.assertEqual(local_parent.crop_species_id, species.pk)
        self.assertEqual(local_parent.growth_duration_days, 65)
        self.assertEqual(local_parent.harvest_duration_days, 21)
        self.assertEqual(local_parent.propagation_duration_days, 28)
        self.assertEqual(local_parent.notes, 'Library notes')
        self.assertEqual(
            Crop.objects.filter(
                project=self.project, crop_species=species, variety_normalized__isnull=True,
            ).count(),
            1,
        )

    def test_cross_language_official_name_preview_sync_and_batch_import_leaves_zero_changes(self):
        import uuid

        species = CropSpecies.objects.create(name='Synthetic CrossLang Brokkoli 2841')
        CropSpeciesTranslation.objects.create(
            species=species,
            language_code='de',
            common_name='Synthetic CrossLang Brokkoli 2841',
        )
        CropSpeciesTranslation.objects.create(
            species=species,
            language_code='en',
            common_name='Synthetic CrossLang Broccoli 2841',
        )
        parent = PublicCrop.objects.create(
            name='Synthetic CrossLang Brokkoli 2841',
            crop_species=species,
            variety='',
            growth_duration_days=80,
            propagation_duration_days=28,
            status='published',
            created_by=self.user,
        )
        local = Crop.objects.create(
            project=self.project,
            name='Synthetic CrossLang Broccoli 2841',
            variety='',
            growth_duration_days=65,
        )

        preview = self.client.get(
            f'/openfarmplanner/api/public-crops/{parent.pk}/import-preview/',
            HTTP_ACCEPT_LANGUAGE='de',
        )
        self.assertEqual(preview.status_code, 200)
        self.assertEqual(len(preview.data['candidates']), 1)
        self.assertEqual(preview.data['candidates'][0]['id'], local.pk)
        self.assertEqual(preview.data['candidates'][0]['match_type'], 'official_name')
        self.assertFalse(preview.data['candidates'][0]['species_match'])

        sync_before = self.client.get(
            f'/openfarmplanner/api/crops/{local.pk}/public-sync/?public_crop_id={parent.pk}',
        )
        self.assertEqual(sync_before.status_code, 200)
        changes = {row['field']: row for row in sync_before.data['changes']}
        self.assertIn('name', changes)
        self.assertFalse(changes['name']['pinnable'])
        self.assertEqual(changes['name']['pin_blocked_reason'], 'identity')

        batch = self.client.post(
            '/openfarmplanner/api/public-crops/import-batch/',
            {
                'expected_project_id': self.project.pk,
                'request_id': str(uuid.uuid4()),
                'groups': [{
                    'parent_id': parent.pk,
                    'decisions': [{
                        'public_crop_id': parent.pk,
                        'base_version': parent.version,
                        'link_to_library': True,
                        'target_id': local.pk,
                        'expected_updated_at': sync_before.data['crop_updated_at'],
                        'pull_fields': ['name', 'propagation_duration_days'],
                        'pin_fields': ['growth_duration_days'],
                    }],
                }],
            },
            format='json',
        )
        self.assertEqual(batch.status_code, 200, batch.data)
        self.assertEqual(batch.data['groups'][0]['entries'][0]['operation'], 'linked')

        local.refresh_from_db()
        self.assertEqual(local.name, 'Synthetic CrossLang Brokkoli 2841')
        self.assertEqual(local.crop_species_id, species.pk)
        self.assertEqual(local.source_public_crop_id, parent.pk)
        self.assertEqual(local.growth_duration_days, 65)
        self.assertEqual(local.propagation_duration_days, 28)

        sync_after = self.client.get(
            f'/openfarmplanner/api/crops/{local.pk}/public-sync/?public_crop_id={parent.pk}',
        )
        self.assertEqual(sync_after.status_code, 200)
        unpinned_changes = [row for row in sync_after.data['changes'] if not row['pinned']]
        self.assertEqual(unpinned_changes, [])

    def test_new_import_translates_only_general_name_constraint_after_rollback(self):
        from unittest.mock import patch

        from django.db import IntegrityError

        entry = PublicCrop.objects.create(
            name='Synthetic raced import', status='published', created_by=self.user,
        )
        before = list(Crop.objects.filter(project=self.project).values())
        history = list(EntityRevision.objects.filter(project=self.project).values())
        save = Crop.save
        for recognized in (True, False):
            failure = IntegrityError(
                'duplicate key violates constraint "unique_general_crop_name_per_project"'
                if recognized else 'Unrelated synthetic import integrity failure'
            )

            def fail_after_save(crop, *args, failure=failure, **kwargs):
                result = save(crop, *args, **kwargs)
                if crop.source_public_crop_id == entry.pk:
                    raise failure
                return result

            with self.subTest(recognized=recognized), patch.object(Crop, 'save', fail_after_save):
                if recognized:
                    response = self.client.post(
                        f'/openfarmplanner/api/public-crops/{entry.pk}/import/', {}, format='json',
                    )
                    self.assertEqual(response.status_code, 409, response.data)
                    self.assertEqual(response.data['code'], 'crop_name_conflict')
                else:
                    with self.assertRaises(IntegrityError):
                        self.client.post(
                            f'/openfarmplanner/api/public-crops/{entry.pk}/import/',
                            {}, format='json',
                        )
            self.assertEqual(list(Crop.objects.filter(project=self.project).values()), before)
            after_history = list(EntityRevision.objects.filter(project=self.project).values())
            self.assertEqual(after_history, history)

    def test_import_rejects_same_variety_under_different_species_but_new_copy_is_unique(self):
        from farm.history.project_restore import ensure_project_checkpoint

        species = CropSpecies.objects.create(name='Different library species')
        entry = PublicCrop.objects.create(
            name=self.crop.name, variety=self.crop.variety, crop_species=species,
            status='published', created_by=self.user,
        )
        ensure_project_checkpoint(self.project)
        models = (Crop, EntityRevision, PublicCrop, PublicCropRevision,
                  PublicCropChangeProposal, CropCompanion, SeedPackage)
        before = {model: list(model._base_manager.order_by('pk').values()) for model in models}
        url = f'/openfarmplanner/api/public-crops/{entry.pk}/import/'
        for establish_link in (True, False):
            with self.subTest(establish_link=establish_link):
                response = self.client.post(url, {
                    'link_to_library': establish_link, 'base_version': entry.version,
                }, format='json')
                self.assertEqual(response.status_code, 409, response.data)
                self.assertEqual(response.data['code'], 'crop_variety_conflict')
                self.assertEqual({
                    model: list(model._base_manager.order_by('pk').values()) for model in models
                }, before)
        response = self.client.post(url, {'mode': 'new'}, format='json')
        self.assertEqual(response.status_code, 201, response.data)
        self.assertTrue(Crop.objects.filter(project=self.project, name='Lettuce (2)',
                                            variety=self.crop.variety).exists())

    def test_import_public_crop_creates_project_local_copy(self):
        public_crop = PublicCrop.objects.create(
            name='Bean',
            variety='Canadian Wonder',
            status='published',
            created_by=self.user,
            growth_duration_days=70,
            harvest_duration_days=30,
            notes='Public notes',
            seed_packages=[{'size_value': 15.0, 'size_unit': 'g'}],
        )

        response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data['operation'], 'created')
        imported = Crop.objects.get(id=response.data['crop']['id'])
        self.assertEqual(imported.project, self.project)
        self.assertEqual(imported.source_public_crop, public_crop)
        self.assertEqual(imported.origin_type, Crop.ORIGIN_IMPORTED)
        self.assertFalse(imported.is_modified_from_source)
        self.assertEqual(imported.seed_packages.count(), 1)
        seed_package = imported.seed_packages.get()
        self.assertEqual(float(seed_package.size_value), 15.0)

        history_url = '/openfarmplanner/api/history/project/'
        history = self.client.get(history_url)
        self.assertEqual(history.status_code, 200, history.data)
        completed = history.data[0]
        self.assertEqual(completed['object_id'], imported.pk)
        self.assertEqual(completed['action'], EntityRevision.ACTION_CREATED)
        self.assertEqual(completed['actor_label'], self.user.email)
        self.assertFalse(any(row['object_type'] == 'seed_package' for row in history.data))

        removed = self.client.delete(f'/openfarmplanner/api/seed-packages/{seed_package.pk}/')
        self.assertEqual(removed.status_code, 204, getattr(removed, 'data', None))
        restored = self.client.post(
            f'{history_url}restore/', {'history_id': completed['history_id']}, format='json',
        )
        self.assertEqual(restored.status_code, 200, restored.data)
        imported.refresh_from_db()
        self.assertEqual(imported.source_public_crop_id, public_crop.pk)
        self.assertEqual(imported.source_public_version, public_crop.version)
        self.assertEqual(imported.seed_packages.get().pk, seed_package.pk)

    def test_import_does_not_overwrite_the_project_seed_safety_margin(self):
        public_crop = PublicCrop.objects.create(
            name='Lettuce',
            variety='Bijella',
            status='published',
            crop_species=self.species,
            created_by=self.user,
            growth_duration_days=70,
        )
        self.crop.source_public_crop = public_crop
        self.crop.source_public_version = public_crop.version
        self.crop.sowing_calculation_safety_percent = 15
        self.crop.save()

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/import/',
            {'mode': 'update'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.crop.refresh_from_db()
        self.assertEqual(self.crop.growth_duration_days, 70)
        self.assertEqual(self.crop.sowing_calculation_safety_percent, 15)

    def test_import_variety_public_crop_also_creates_missing_local_general_crop(self):
        bean_species = CropSpecies.objects.create(name='Bean')
        PublicCrop.objects.create(
            name='Bean',
            variety='',
            status='published',
            created_by=self.user,
            crop_species=bean_species,
            crop_family_id='Fabaceae',
            growth_duration_days=110,
        )
        variety_public_crop = PublicCrop.objects.create(
            name='Bean',
            variety='Canadian Wonder',
            status='published',
            created_by=self.user,
            crop_species=bean_species,
            crop_family_id='Fabaceae',
            growth_duration_days=110,
        )

        response = self.client.post(f'/openfarmplanner/api/public-crops/{variety_public_crop.id}/import/', {}, format='json')

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        general = Crop.objects.get(project=self.project, crop_species=bean_species, variety='')
        self.assertEqual(general.crop_family_id, 'Fabaceae')
        self.assertEqual(general.growth_duration_days, 110)
        self.assertEqual(general.origin_type, Crop.ORIGIN_IMPORTED)

    def test_import_general_name_match_requires_explicit_target_confirmation(self):
        """A project has one general crop per name, whatever its species: the
        import used to fail on that constraint instead of creating the crop."""
        Crop.objects.create(project=self.project, name='Paprika', variety='')
        other_species = CropSpecies.objects.create(name='Name collision pepper')
        entry = PublicCrop.objects.create(
            name='Paprika', variety='', status='published', created_by=self.user,
            crop_species=other_species, growth_duration_days=90, harvest_duration_days=30,
        )

        response = self.client.post(f'/openfarmplanner/api/public-crops/{entry.id}/import/', {}, format='json')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'existing_crop_requires_link')
        self.assertEqual(Crop.objects.filter(project=self.project, name='Paprika').count(), 1)
        self.assertFalse(Crop.objects.filter(project=self.project, name='Paprika (2)').exists())

    def test_import_variety_skips_its_general_crop_when_the_name_is_taken(self):
        own_species = CropSpecies.objects.create(name='Name collision own pepper')
        other_species = CropSpecies.objects.create(name='Name collision other pepper')
        own_general = Crop.objects.create(project=self.project, name='Paprika', variety='', crop_species=own_species)
        PublicCrop.objects.create(
            name='Paprika', variety='', status='published', created_by=self.user,
            crop_species=other_species, growth_duration_days=90, harvest_duration_days=30,
        )
        variety_entry = PublicCrop.objects.create(
            name='Paprika', variety='Frühzauber', status='published', created_by=self.user,
            crop_species=other_species, growth_duration_days=90, harvest_duration_days=30,
        )

        response = self.client.post(f'/openfarmplanner/api/public-crops/{variety_entry.id}/import/', {}, format='json')

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(Crop.objects.get(id=response.data['crop']['id']).variety, 'Frühzauber')
        self.assertEqual(
            list(Crop.objects.filter(project=self.project, variety='').values_list('id', flat=True)),
            [own_general.id],
        )

    def test_import_variety_public_crop_does_not_touch_existing_local_general_crop(self):
        bean_species = CropSpecies.objects.create(name='Bean')
        PublicCrop.objects.create(
            name='Bean', variety='', status='published', created_by=self.user,
            crop_species=bean_species, crop_family_id='Fabaceae',
        )
        variety_public_crop = PublicCrop.objects.create(
            name='Bean', variety='Canadian Wonder', status='published', created_by=self.user,
            crop_species=bean_species, crop_family_id='Fabaceae',
        )
        existing_general = Crop.objects.create(
            name='Bean', variety='', crop_species=bean_species, crop_family_id='Malvaceae', project=self.project,
        )

        response = self.client.post(f'/openfarmplanner/api/public-crops/{variety_public_crop.id}/import/', {}, format='json')

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(Crop.objects.filter(project=self.project, crop_species=bean_species, variety='').count(), 1)
        existing_general.refresh_from_db()
        self.assertEqual(existing_general.crop_family_id, 'Malvaceae')

    def test_public_crop_list_shows_no_import_status_when_not_yet_imported(self):
        PublicCrop.objects.create(
            name='Bean', variety='Canadian Wonder', status='published', created_by=self.user,
        )

        response = self.client.get('/openfarmplanner/api/public-crops/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        entry = next(row for row in response.data['results'] if row['name'] == 'Bean')
        self.assertIsNone(entry['project_import_status'])

    def test_public_crop_detail_shows_import_status_after_import(self):
        public_crop = PublicCrop.objects.create(
            name='Bean', variety='Canadian Wonder', status='published', created_by=self.user,
        )
        import_response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')
        imported_id = import_response.data['crop']['id']

        detail_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/')

        self.assertEqual(detail_response.status_code, status.HTTP_200_OK)
        self.assertEqual(detail_response.data['project_import_status'], {
            'crop_id': imported_id,
            'crop_name': 'Bean (Canadian Wonder)',
            'is_modified_from_source': False,
            'is_up_to_date': True,
        })

    def test_public_crop_import_status_reports_a_pending_library_change_as_not_up_to_date(self):
        public_crop = PublicCrop.objects.create(
            name='Bean', variety='Canadian Wonder', status='published', created_by=self.user,
            notes='Public notes',
        )
        self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')
        PublicCrop.objects.filter(id=public_crop.id).update(
            notes='Revised public notes', version=public_crop.version + 1,
        )

        detail_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/')

        self.assertFalse(detail_response.data['project_import_status']['is_up_to_date'])

    def test_public_crop_import_status_stays_up_to_date_for_a_version_bump_without_field_changes(self):
        public_crop = PublicCrop.objects.create(
            name='Bean', variety='Canadian Wonder', status='published', created_by=self.user,
            notes='Public notes',
        )
        self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')
        # A translation-only edit bumps the version without touching any
        # compared field, which the import endpoint reports as 'unchanged'.
        PublicCrop.objects.filter(id=public_crop.id).update(version=public_crop.version + 1)

        detail_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/')

        self.assertTrue(detail_response.data['project_import_status']['is_up_to_date'])

    def test_public_crop_import_status_reports_a_locally_modified_copy_as_not_up_to_date(self):
        public_crop = PublicCrop.objects.create(
            name='Bean', variety='Canadian Wonder', status='published', created_by=self.user,
            notes='Public notes',
        )
        import_response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')
        imported = Crop.objects.get(id=import_response.data['crop']['id'])
        imported.notes = 'Locally edited notes'
        imported.save()

        detail_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/')

        # The re-import raises the conflict the dialog resolves, so the action
        # must stay clickable even though nothing in the library moved.
        self.assertFalse(detail_response.data['project_import_status']['is_up_to_date'])

    def test_public_crop_edit_response_keeps_the_project_import_status(self):
        """A write response feeds the library page's import/update button directly.

        The edit endpoint re-serializes a freshly locked row, so without the
        view re-attaching the project-import prefetch the response would report
        the entry as never imported and the button would fall back to its
        "import" label and lose the `is_up_to_date` state.
        """
        self.user.is_staff = True
        self.user.save(update_fields=['is_staff'])
        public_crop = PublicCrop.objects.create(
            name='Bean', variety='Canadian Wonder', status='published', created_by=self.user,
            notes='Public notes',
        )
        self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')

        response = self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            {'notes': 'Revised public notes', 'base_version': public_crop.version},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        import_status = response.data['project_import_status']
        self.assertIsNotNone(import_status)
        # The edit moved the entry past the copy, so the update action has to
        # come back on without waiting for a list reload.
        self.assertFalse(import_status['is_up_to_date'])

    def test_public_crop_import_status_flags_local_modification(self):
        public_crop = PublicCrop.objects.create(
            name='Bean', variety='Canadian Wonder', status='published', created_by=self.user,
            notes='Public notes',
        )
        import_response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')
        imported_id = import_response.data['crop']['id']
        Crop.objects.filter(id=imported_id).update(notes='Locally edited notes')
        imported = Crop.objects.get(id=imported_id)
        imported.notes = 'Locally edited again'
        imported.save()

        detail_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/')

        self.assertTrue(detail_response.data['project_import_status']['is_modified_from_source'])

    def test_public_crop_import_status_is_project_scoped(self):
        public_crop = PublicCrop.objects.create(
            name='Bean', variety='Canadian Wonder', status='published', created_by=self.user,
        )
        self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')

        other_project = Project.objects.create(name='Other Project', slug='other-project')
        ProjectMembership.objects.create(user=self.user, project=other_project, role='admin')
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(other_project.id)

        detail_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/')

        self.assertIsNone(detail_response.data['project_import_status'])

    def test_public_crop_exposes_imported_crops_count_across_projects(self):
        public_crop = PublicCrop.objects.create(
            name='Bean', variety='Canadian Wonder', status='published', created_by=self.user,
        )
        self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')

        other_project = Project.objects.create(name='Other Project', slug='other-project')
        ProjectMembership.objects.create(user=self.user, project=other_project, role='admin')
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(other_project.id)
        self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')

        detail_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/')
        self.assertEqual(detail_response.data['imported_crops_count'], 2)

        list_response = self.client.get('/openfarmplanner/api/public-crops/')
        entry = next(row for row in list_response.data['results'] if row['id'] == public_crop.id)
        self.assertEqual(entry['imported_crops_count'], 2)

    def test_public_crop_edit_response_reports_imported_crops_count(self):
        self.user.is_staff = True
        self.user.save(update_fields=['is_staff'])
        public_crop = PublicCrop.objects.create(
            name='Bean', variety='Canadian Wonder', status='published', created_by=self.user, version=1,
        )
        self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')

        response = self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            {'base_version': 1, 'variety': 'Canadian Wonder II'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['imported_crops_count'], 1)

    def test_import_public_crop_keeps_species_translation_link_and_serves_english_name(self):
        species = CropSpecies.objects.create(name='Localized Import Species 1')
        CropSpeciesTranslation.objects.create(species=species, language_code='de', common_name='Ackerbohne')
        CropSpeciesTranslation.objects.create(species=species, language_code='en', common_name='Broad bean')
        public_crop = PublicCrop.objects.create(
            name='Ackerbohne',
            variety='Hangdown',
            status='published',
            crop_species=species,
            created_by=self.user,
            notes='Deutsche Beschreibung',
            original_language_code='de',
        )
        PublicCropTranslation.objects.create(
            public_crop=public_crop,
            language_code='de',
            description='Deutsche Beschreibung',
        )
        PublicCropTranslation.objects.create(
            public_crop=public_crop,
            language_code='en',
            description='English description',
        )

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/import/',
            {},
            format='json',
            HTTP_ACCEPT_LANGUAGE='en',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        imported = Crop.objects.select_related('crop_species', 'source_public_crop').get(id=response.data['crop']['id'])
        self.assertEqual(imported.name, 'Ackerbohne')
        self.assertEqual(imported.crop_species, species)
        self.assertEqual(imported.source_public_crop, public_crop)
        self.assertEqual(imported.crop_species.translations_by_language(), {
            'de': 'Ackerbohne',
            'en': 'Broad bean',
        })
        self.assertEqual(imported.source_public_crop.descriptions_by_language(), {
            'de': 'Deutsche Beschreibung',
            'en': 'English description',
        })
        self.assertEqual(response.data['crop']['crop_display_name'], 'Broad bean')
        self.assertEqual(response.data['crop']['crop_display_language_code'], 'en')
        self.assertEqual(response.data['crop']['notes'], 'English description')
        self.assertEqual(response.data['crop']['notes_language_code'], 'en')
        self.assertEqual(response.data['crop']['description_language_code'], 'en')
        self.assertEqual(response.data['crop']['crop_species_translations'], {
            'de': 'Ackerbohne',
            'en': 'Broad bean',
        })

        detail_response = self.client.get(
            f'/openfarmplanner/api/crops/{imported.id}/',
            HTTP_ACCEPT_LANGUAGE='en',
        )

        self.assertEqual(detail_response.status_code, status.HTTP_200_OK)
        self.assertEqual(detail_response.data['name'], 'Ackerbohne')
        self.assertEqual(detail_response.data['crop_display_name'], 'Broad bean')
        self.assertEqual(detail_response.data['crop_display_language_code'], 'en')
        self.assertEqual(detail_response.data['notes'], 'English description')
        self.assertEqual(detail_response.data['description_language_code'], 'en')

    def test_imported_crop_detail_serves_german_name_when_requested(self):
        species = CropSpecies.objects.create(name='Localized Import Species 2')
        CropSpeciesTranslation.objects.create(species=species, language_code='de', common_name='Ackerbohne')
        CropSpeciesTranslation.objects.create(species=species, language_code='en', common_name='Broad bean')
        public_crop = PublicCrop.objects.create(
            name='Ackerbohne',
            variety='Hangdown',
            status='published',
            crop_species=species,
            created_by=self.user,
            original_language_code='de',
        )
        import_response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')
        imported_id = import_response.data['crop']['id']

        detail_response = self.client.get(
            f'/openfarmplanner/api/crops/{imported_id}/',
            HTTP_ACCEPT_LANGUAGE='de',
        )

        self.assertEqual(detail_response.status_code, status.HTTP_200_OK)
        self.assertEqual(detail_response.data['crop_display_name'], 'Ackerbohne')
        self.assertEqual(detail_response.data['crop_display_language_code'], 'de')
        self.assertIsNone(detail_response.data['description_language_code'])

    def test_imported_crop_detail_reports_original_notes_language(self):
        species = CropSpecies.objects.create(name='Localized Import Species With Notes')
        CropSpeciesTranslation.objects.create(
            species=species,
            language_code='de',
            common_name='Ackerbohne',
        )
        public_crop = PublicCrop.objects.create(
            name='Ackerbohne',
            variety='Hangdown',
            notes='Deutsche Beschreibung',
            status='published',
            crop_species=species,
            created_by=self.user,
            original_language_code='de',
        )
        PublicCropTranslation.objects.create(
            public_crop=public_crop,
            language_code='de',
            description='Deutsche Beschreibung',
        )
        import_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/import/',
            {},
            format='json',
        )
        imported_id = import_response.data['crop']['id']

        detail_response = self.client.get(
            f'/openfarmplanner/api/crops/{imported_id}/',
            HTTP_ACCEPT_LANGUAGE='de',
        )

        self.assertEqual(detail_response.status_code, status.HTTP_200_OK)
        self.assertEqual(detail_response.data['notes'], 'Deutsche Beschreibung')
        self.assertEqual(detail_response.data['description_language_code'], 'de')

    def test_import_by_english_user_keeps_german_only_notes_german(self):
        """A German-only description imported from an English UI stays German.

        Project crops hold one ``notes`` text whose language is the entry's
        original language; the request language must not relabel it, and the
        import must not create an English translation on the entry.
        """
        public_crop = PublicCrop.objects.create(
            name='Ackerbohne',
            variety='Hangdown',
            notes='Nur deutsche Notizen',
            status='published',
            created_by=self.user,
            original_language_code='de',
        )
        PublicCropTranslation.objects.create(
            public_crop=public_crop,
            language_code='de',
            description='Nur deutsche Notizen',
        )

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/import/',
            {},
            format='json',
            HTTP_ACCEPT_LANGUAGE='en',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        imported = Crop.objects.get(id=response.data['crop']['id'])
        self.assertEqual(imported.notes, 'Nur deutsche Notizen')
        self.assertEqual(response.data['crop']['description_language_code'], 'de')
        self.assertEqual(public_crop.descriptions_by_language(), {'de': 'Nur deutsche Notizen'})

        detail_response = self.client.get(
            f'/openfarmplanner/api/crops/{imported.id}/',
            HTTP_ACCEPT_LANGUAGE='en',
        )
        self.assertEqual(detail_response.data['notes'], 'Nur deutsche Notizen')
        self.assertEqual(detail_response.data['description_language_code'], 'de')

    def test_imported_crop_detail_falls_back_when_requested_translation_is_missing(self):
        species = CropSpecies.objects.create(name='Localized Import Species 3')
        CropSpeciesTranslation.objects.create(species=species, language_code='de', common_name='Ackerbohne')
        public_crop = PublicCrop.objects.create(
            name='Ackerbohne',
            variety='Hangdown',
            status='published',
            crop_species=species,
            created_by=self.user,
            original_language_code='de',
        )
        import_response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')
        imported_id = import_response.data['crop']['id']

        detail_response = self.client.get(
            f'/openfarmplanner/api/crops/{imported_id}/',
            HTTP_ACCEPT_LANGUAGE='en',
        )

        self.assertEqual(detail_response.status_code, status.HTTP_200_OK)
        self.assertEqual(detail_response.data['crop_display_name'], 'Ackerbohne')
        self.assertEqual(detail_response.data['crop_display_language_code'], 'de')

    def test_editing_imported_crop_does_not_change_public_crop(self):
        public_crop = PublicCrop.objects.create(
            name='Carrot',
            variety='Mokum',
            status='published',
            created_by=self.user,
            growth_duration_days=90,
            harvest_duration_days=14,
        )
        import_response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')
        imported_id = import_response.data['crop']['id']

        detail_response = self.client.get(f'/openfarmplanner/api/crops/{imported_id}/')
        payload = dict(detail_response.data)
        payload['growth_duration_days'] = 120
        payload['cultivation_types'] = ['pre_cultivation']
        payload['cultivation_type'] = 'pre_cultivation'
        payload['supplier'] = None
        payload['supplier_id'] = None
        payload.pop('image_file', None)

        update_response = self.client.put(
            f'/openfarmplanner/api/crops/{imported_id}/',
            payload,
            format='json',
        )

        self.assertEqual(update_response.status_code, status.HTTP_200_OK)
        public_crop.refresh_from_db()
        imported = Crop.objects.get(id=imported_id)
        self.assertEqual(public_crop.growth_duration_days, 90)
        self.assertEqual(imported.growth_duration_days, 120)
        self.assertEqual(imported.origin_type, Crop.ORIGIN_IMPORTED)
        self.assertTrue(imported.is_modified_from_source)

    def test_editing_imported_crop_normalizes_long_origin_type_without_db_error(self):
        public_crop = PublicCrop.objects.create(
            name='Pepper',
            variety='Red Flame',
            status='published',
            created_by=self.user,
            growth_duration_days=85,
            harvest_duration_days=20,
        )
        import_response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')
        imported_id = import_response.data['crop']['id']

        detail_response = self.client.get(f'/openfarmplanner/api/crops/{imported_id}/')
        payload = dict(detail_response.data)
        payload['notes'] = 'Changed locally'
        payload['cultivation_types'] = ['pre_cultivation']
        payload['cultivation_type'] = 'pre_cultivation'
        payload['origin_type'] = 'imported_from_public_library_template'
        payload['supplier'] = None
        payload['supplier_id'] = None
        payload.pop('image_file', None)

        update_response = self.client.put(f'/openfarmplanner/api/crops/{imported_id}/', payload, format='json')

        self.assertEqual(update_response.status_code, status.HTTP_200_OK)
        imported = Crop.objects.get(id=imported_id)
        self.assertEqual(imported.origin_type, Crop.ORIGIN_IMPORTED)
        self.assertTrue(imported.is_modified_from_source)

    def test_editing_imported_crop_with_supplier_name_and_null_supplier_id_keeps_supplier_null(self):
        public_crop = PublicCrop.objects.create(
            name='Lettuce',
            variety='Winter Density',
            status='published',
            created_by=self.user,
        )
        import_response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')
        self.assertEqual(import_response.status_code, status.HTTP_201_CREATED, import_response.data)
        imported_id = import_response.data['crop']['id']

        # Public crops no longer carry supplier data, so seed this
        # pre-existing legacy text value directly to test that a PUT with an
        # explicit null supplier_id (and a supplier_name that is therefore
        # ignored) does not wipe it out.
        Crop.objects.filter(id=imported_id).update(seed_supplier='Reinsaat')

        detail_response = self.client.get(f'/openfarmplanner/api/crops/{imported_id}/')
        payload = dict(detail_response.data)
        payload['notes'] = 'Local edit'
        payload['supplier_id'] = None
        payload['supplier_name'] = 'Reinsaat'
        payload['cultivation_types'] = ['pre_cultivation']
        payload['cultivation_type'] = 'pre_cultivation'
        payload.pop('image_file', None)

        update_response = self.client.put(f'/openfarmplanner/api/crops/{imported_id}/', payload, format='json')

        self.assertEqual(update_response.status_code, status.HTTP_200_OK)
        imported = Crop.objects.get(id=imported_id)
        self.assertIsNone(imported.supplier_id)
        self.assertEqual(imported.seed_supplier, 'Reinsaat')

    def test_reimporting_an_unchanged_import_is_a_no_op(self):
        public_crop = PublicCrop.objects.create(
            name='Carrot',
            variety='Nantes',
            status='published',
            created_by=self.user,
            growth_duration_days=70,
        )
        first_response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')
        imported_id = first_response.data['crop']['id']
        revision_count_after_first_import = EntityRevision.objects.filter(entity_type='crop', object_id=imported_id).count()

        second_response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')

        self.assertEqual(second_response.status_code, status.HTTP_200_OK)
        self.assertEqual(second_response.data['operation'], 'unchanged')
        self.assertEqual(second_response.data['crop']['id'], imported_id)
        self.assertEqual(Crop.objects.filter(source_public_crop=public_crop).count(), 1)
        self.assertEqual(
            EntityRevision.objects.filter(entity_type='crop', object_id=imported_id).count(),
            revision_count_after_first_import,
        )

    def test_reimporting_after_library_update_with_no_local_changes_syncs_automatically(self):
        public_crop = PublicCrop.objects.create(
            name='Carrot',
            variety='Nantes',
            status='published',
            created_by=self.user,
            growth_duration_days=70,
        )
        first_response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')
        imported_id = first_response.data['crop']['id']
        revision_count_after_first_import = EntityRevision.objects.filter(entity_type='crop', object_id=imported_id).count()

        public_crop.growth_duration_days = 80
        public_crop.version = 2
        public_crop.save(update_fields=['growth_duration_days', 'version'])

        second_response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')

        self.assertEqual(second_response.status_code, status.HTTP_200_OK)
        self.assertEqual(second_response.data['operation'], 'updated')
        self.assertEqual(second_response.data['crop']['id'], imported_id)
        self.assertEqual(Crop.objects.filter(source_public_crop=public_crop).count(), 1)
        imported = Crop.objects.get(id=imported_id)
        self.assertEqual(imported.growth_duration_days, 80)
        self.assertEqual(imported.source_public_version, 2)
        self.assertFalse(imported.is_modified_from_source)
        self.assertEqual(
            EntityRevision.objects.filter(entity_type='crop', object_id=imported_id).count(),
            revision_count_after_first_import + 1,
        )

        replay = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.pk}/import/',
            {'mode': 'update', 'base_version': public_crop.version}, format='json',
        )
        self.assertEqual(replay.status_code, 200, replay.data)
        metrics = build_crop_library_operations(timezone.now(), excluded_project_ids=set())
        self.assertEqual(metrics.linked_updates, OperationTotal(1, 1))

    def test_reimporting_after_version_bump_with_no_compared_change_is_a_no_op(self):
        """A library version bump that touches only a non-compared field (here
        the project-local ``display_color``) is not a real update: the auto
        re-import must report ``unchanged`` and record no revision, matching
        ``has_pending_public_crop_update`` -- the detail badge and the re-import
        decision must never disagree over a version-only bump."""
        public_crop = PublicCrop.objects.create(
            name='Carrot',
            variety='Nantes',
            status='published',
            created_by=self.user,
            growth_duration_days=70,
        )
        first_response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')
        imported_id = first_response.data['crop']['id']
        revision_count_after_first_import = EntityRevision.objects.filter(entity_type='crop', object_id=imported_id).count()

        public_crop.display_color = '#123456'
        public_crop.version = 2
        public_crop.save(update_fields=['display_color', 'version'])

        second_response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')

        self.assertEqual(second_response.status_code, status.HTTP_200_OK)
        self.assertEqual(second_response.data['operation'], 'unchanged')
        self.assertEqual(second_response.data['crop']['id'], imported_id)
        self.assertEqual(Crop.objects.filter(source_public_crop=public_crop).count(), 1)
        imported = Crop.objects.get(id=imported_id)
        self.assertFalse(imported.is_modified_from_source)
        self.assertEqual(
            EntityRevision.objects.filter(entity_type='crop', object_id=imported_id).count(),
            revision_count_after_first_import,
        )

    def test_reimporting_with_local_changes_requires_confirmation(self):
        public_crop = PublicCrop.objects.create(
            name='Carrot',
            variety='Nantes',
            status='published',
            created_by=self.user,
            growth_duration_days=70,
        )
        first_response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')
        imported_id = first_response.data['crop']['id']
        imported = Crop.objects.get(id=imported_id)
        imported.notes = 'Local edit'
        imported.save()
        self.assertTrue(Crop.objects.get(id=imported_id).is_modified_from_source)

        response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'import_requires_confirmation')
        self.assertEqual(response.data['existing_crop_id'], imported_id)
        self.assertEqual(Crop.objects.filter(source_public_crop=public_crop).count(), 1)

    def test_reimporting_after_variety_rename_flags_variety_changed_in_confirmation_response(self):
        """A public variety rename propagates through the existing 4-case import model.

        Renaming the linked public entry's variety and then re-importing into a
        locally-modified copy should raise the same confirmation-required
        conflict as any other field change, with `variety_changed` set so the
        frontend can call the identity rename out explicitly.
        """
        self.user.is_staff = True
        self.user.save(update_fields=['is_staff'])
        public_crop = PublicCrop.objects.create(
            name='Carrot', variety='Nantes', status='published', created_by=self.user,
            growth_duration_days=70,
        )
        first_response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')
        imported_id = first_response.data['crop']['id']
        imported = Crop.objects.get(id=imported_id)
        imported.notes = 'Local edit'
        imported.save()

        self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            {'base_version': public_crop.version, 'variety': 'Nantes II'},
            format='json',
        )

        response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'import_requires_confirmation')
        self.assertTrue(response.data['variety_changed'])
        self.assertEqual(response.data['existing_variety'], 'Nantes')
        self.assertEqual(response.data['public_variety'], 'Nantes II')

    def _import_and_rename_variety(self, *, variety: str = 'Nantes', renamed_to: str = 'Nantes II'):
        """Publish `variety`, import it into the project, then rename it publicly."""
        self.user.is_staff = True
        self.user.save(update_fields=['is_staff'])
        public_crop = PublicCrop.objects.create(
            name='Carrot', variety=variety, status='published', created_by=self.user,
            growth_duration_days=70,
        )
        import_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json',
        )
        imported = Crop.objects.get(id=import_response.data['crop']['id'])
        self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            {'base_version': public_crop.version, 'variety': renamed_to},
            format='json',
        )
        public_crop.refresh_from_db()
        return public_crop, imported

    def test_public_update_preview_reports_variety_rename_for_unmodified_copy(self):
        """A public variety rename must surface on the private crop as a pending update.

        The rename is only ever applied after the user confirms it, so the
        preview is what makes it visible at all — without `variety` in the
        compared field set the copy would keep the old Sorte with no hint.
        """
        _, imported = self._import_and_rename_variety()

        response = self.client.get(f'/openfarmplanner/api/crops/{imported.id}/public-update/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(response.data['available'])
        self.assertEqual(response.data['local_version'], 1)
        self.assertEqual(response.data['public_version'], 2)
        self.assertFalse(response.data['has_local_changes'])
        self.assertEqual(
            [change for change in response.data['changes'] if change['field'] == 'variety'],
            [{
                'field': 'variety', 'local_value': 'Nantes', 'public_value': 'Nantes II',
                'locally_changed': False, 'can_keep_local': False,
                'pinnable': False, 'pin_blocked_reason': 'identity', 'pull_blocked_reason': None,
                'not_accepted': False, 'moderator_note': '',
            }],
        )
        imported.refresh_from_db()
        self.assertEqual(imported.variety, 'Nantes', 'the preview must not apply anything')

    def test_public_update_preview_flags_local_changes_alongside_the_rename(self):
        _, imported = self._import_and_rename_variety()
        imported.notes = 'Local edit'
        imported.save()

        response = self.client.get(f'/openfarmplanner/api/crops/{imported.id}/public-update/')

        self.assertTrue(response.data['available'])
        self.assertTrue(response.data['has_local_changes'])
        changed_fields = {change['field'] for change in response.data['changes']}
        self.assertIn('variety', changed_fields)
        self.assertIn('notes', changed_fields)

    def test_public_update_preview_reports_nothing_for_a_current_copy(self):
        public_crop = PublicCrop.objects.create(
            name='Carrot', variety='Nantes', status='published', created_by=self.user,
            growth_duration_days=70,
        )
        import_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json',
        )
        imported_id = import_response.data['crop']['id']

        response = self.client.get(f'/openfarmplanner/api/crops/{imported_id}/public-update/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data, {'available': False})

    def test_a_version_bump_with_no_compared_field_change_is_not_a_pending_update(self):
        """A translation-only edit (or a value the copy already matches) bumps
        the public version but leaves every compared field equal — nothing to
        review, so no notice and the push stays blocked as "no local changes"."""
        public_crop = PublicCrop.objects.create(
            name='Carrot', variety='Nantes', status='published', created_by=self.user,
            growth_duration_days=70, display_color='#123456',
        )
        import_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json',
        )
        imported = Crop.objects.get(id=import_response.data['crop']['id'])
        PublicCrop.objects.filter(pk=public_crop.pk).update(version=public_crop.version + 1)

        preview = self.client.get(f'/openfarmplanner/api/crops/{imported.id}/public-update/')
        self.assertEqual(preview.data, {'available': False})

        rows = {row['id']: row for row in self.client.get('/openfarmplanner/api/crops/').data['results']}
        self.assertFalse(rows[imported.id]['public_update_available'])
        self.assertFalse(rows[imported.id]['public_update_rejected'])
        self.assertEqual(rows[imported.id]['public_publish_blocked_reason'], 'no_local_changes')

        reject = self.client.post(
            f'/openfarmplanner/api/crops/{imported.id}/public-update/reject/', {}, format='json',
        )
        self.assertEqual(reject.status_code, status.HTTP_400_BAD_REQUEST)

    def test_a_display_color_only_difference_is_not_a_pending_update(self):
        """Legacy library colors have no effect on a project's color choices."""
        PublicCrop.objects.create(
            name='Carrot', status='published', created_by=self.user,
            display_color='#227744', crop_species=self.species,
        )
        public_crop = PublicCrop.objects.create(
            name='Carrot', variety='Danvers', status='published', created_by=self.user,
            growth_duration_days=70, display_color='#227744', crop_species=self.species,
        )
        import_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json',
        )
        imported = Crop.objects.get(id=import_response.data['crop']['id'])
        parent = Crop.objects.get(
            project=self.project, crop_species=self.species, variety_normalized__isnull=True,
        )
        self.assertEqual(imported.display_color, '')
        self.assertEqual(
            import_response.data['crop']['effective_display_color'], parent.display_color,
        )
        self.assertNotEqual(parent.display_color, '#227744')
        imported.display_color = '#445566'
        imported.save()
        imported.refresh_from_db()
        self.assertFalse(imported.is_modified_from_source)
        # Bump the version and change *only* the colour.
        PublicCrop.objects.filter(pk=public_crop.pk).update(
            version=public_crop.version + 1, display_color='#abcdef',
        )
        self.assertNotEqual(imported.display_color, '#abcdef')

        preview = self.client.get(f'/openfarmplanner/api/crops/{imported.id}/public-update/')
        self.assertEqual(preview.data, {'available': False})
        PublicCrop.objects.filter(pk=public_crop.pk).update(growth_duration_pre_cultivation_days=90)
        applied = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/import/',
            {'mode': 'update'}, format='json',
        )
        self.assertEqual(applied.status_code, 200, applied.data)
        imported.refresh_from_db()
        self.assertEqual(imported.display_color, '#445566')

    def test_crop_list_flags_a_pending_public_update(self):
        _, imported = self._import_and_rename_variety()

        response = self.client.get('/openfarmplanner/api/crops/')

        rows = {row['id']: row for row in response.data['results']}
        self.assertTrue(rows[imported.id]['public_update_available'])
        self.assertFalse(rows[self.crop.id]['public_update_available'])

    def _reject_public_update(self, crop_id: int):
        return self.client.post(
            f'/openfarmplanner/api/crops/{crop_id}/public-update/reject/', {}, format='json',
        )

    def test_rejecting_a_public_update_silences_the_notice_without_touching_the_copy(self):
        _, imported = self._import_and_rename_variety()

        response = self._reject_public_update(imported.id)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertFalse(response.data['public_update_available'])
        self.assertTrue(response.data['public_update_rejected'])
        imported.refresh_from_db()
        self.assertEqual(imported.variety, 'Nantes', 'rejecting must not change the local copy')
        self.assertEqual(imported.source_public_version, 1)
        self.assertFalse(imported.is_modified_from_source)

    def test_rejected_update_keeps_the_diff_reachable_for_a_later_change_of_mind(self):
        """The user must be able to reopen the diff without waiting for a new public edit."""
        _, imported = self._import_and_rename_variety()
        self._reject_public_update(imported.id)

        response = self.client.get(f'/openfarmplanner/api/crops/{imported.id}/public-update/')

        self.assertTrue(response.data['available'])
        self.assertTrue(response.data['is_rejected'])
        self.assertEqual(
            [change for change in response.data['changes'] if change['field'] == 'variety'],
            [{
                'field': 'variety', 'local_value': 'Nantes', 'public_value': 'Nantes II',
                'locally_changed': False, 'can_keep_local': False,
                'pinnable': False, 'pin_blocked_reason': 'identity', 'pull_blocked_reason': None,
                'not_accepted': False, 'moderator_note': '',
            }],
        )

    def test_a_newer_public_version_surfaces_the_notice_again_after_a_rejection(self):
        public_crop, imported = self._import_and_rename_variety()
        self._reject_public_update(imported.id)

        self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            {'base_version': public_crop.version, 'growth_duration_days': 90},
            format='json',
        )

        response = self.client.get('/openfarmplanner/api/crops/')
        row = {item['id']: item for item in response.data['results']}[imported.id]
        self.assertTrue(row['public_update_available'])
        self.assertFalse(row['public_update_rejected'])

    def test_applying_the_update_clears_an_earlier_rejection(self):
        public_crop, imported = self._import_and_rename_variety()
        self._reject_public_update(imported.id)

        self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/import/',
            {'mode': 'update'},
            format='json',
        )

        imported.refresh_from_db()
        self.assertIsNone(imported.rejected_public_version)

    def test_rejecting_without_a_pending_update_is_a_bad_request(self):
        public_crop = PublicCrop.objects.create(
            name='Carrot', variety='Nantes', status='published', created_by=self.user,
            growth_duration_days=70,
        )
        import_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json',
        )

        response = self._reject_public_update(import_response.data['crop']['id'])

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'no_pending_public_update')

    def test_publish_block_reason_tracks_the_update_decision_states(self):
        public_crop, imported = self._import_and_rename_variety()
        rows = {row['id']: row for row in self.client.get('/openfarmplanner/api/crops/').data['results']}
        self.assertEqual(rows[imported.id]['public_publish_blocked_reason'], 'update_pending')

        self._reject_public_update(imported.id)
        rows = {row['id']: row for row in self.client.get('/openfarmplanner/api/crops/').data['results']}
        self.assertEqual(rows[imported.id]['public_publish_blocked_reason'], 'update_rejected')

        self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/import/',
            {'mode': 'update'},
            format='json',
        )
        rows = {row['id']: row for row in self.client.get('/openfarmplanner/api/crops/').data['results']}
        self.assertEqual(rows[imported.id]['public_publish_blocked_reason'], 'no_local_changes')

        imported.refresh_from_db()
        imported.notes = 'Local edit after aligning'
        imported.save()
        rows = {row['id']: row for row in self.client.get('/openfarmplanner/api/crops/').data['results']}
        self.assertIsNone(rows[imported.id]['public_publish_blocked_reason'])

    def test_manual_crops_are_never_publish_blocked(self):
        response = self.client.get('/openfarmplanner/api/crops/')

        rows = {row['id']: row for row in response.data['results']}
        self.assertIsNone(rows[self.crop.id]['public_publish_blocked_reason'])

    def test_owner_publish_block_reason_tracks_local_changes_without_an_import_link(self):
        """A crop published straight from local data (never imported) has no
        `source_public_crop`, so the block reason must be derived by comparing
        against the owned entry directly instead of the import-lineage fields."""
        self.publish_current_crop()

        rows = {row['id']: row for row in self.client.get('/openfarmplanner/api/crops/').data['results']}
        self.assertEqual(rows[self.crop.id]['public_publish_blocked_reason'], 'no_local_changes')

        self.crop.refresh_from_db()
        self.crop.notes = 'Local edit after publishing'
        self.crop.save()
        rows = {row['id']: row for row in self.client.get('/openfarmplanner/api/crops/').data['results']}
        self.assertIsNone(rows[self.crop.id]['public_publish_blocked_reason'])

    def test_publishing_over_a_rejected_public_version_is_refused(self):
        """The lock exists so a declined public change cannot be silently overwritten."""
        public_crop, imported = self._import_and_rename_variety()
        imported.notes = 'Local edit'
        imported.save()
        self._reject_public_update(imported.id)

        response = self.client.post(
            f'/openfarmplanner/api/crops/{imported.id}/publish-public/',
            {
                'crop_species_id': self.species.id,
                'original_language_code': 'de',
                'accepted_public_library_terms': True,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'public_crop_update_blocked')
        self.assertEqual(response.data['reason'], 'update_rejected')
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.variety, 'Nantes II')

    def test_confirming_the_update_applies_the_variety_rename_to_an_unmodified_copy(self):
        public_crop, imported = self._import_and_rename_variety()

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/import/',
            {'mode': 'update'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['operation'], 'updated')
        imported.refresh_from_db()
        self.assertEqual(imported.variety, 'Nantes II')
        self.assertEqual(imported.source_public_version, 2)
        self.assertFalse(imported.is_modified_from_source)
        preview = self.client.get(f'/openfarmplanner/api/crops/{imported.id}/public-update/')
        self.assertFalse(preview.data['available'])

    def test_reimporting_with_mode_update_overwrites_local_changes(self):
        public_crop = PublicCrop.objects.create(
            name='Carrot',
            variety='Nantes',
            status='published',
            created_by=self.user,
            growth_duration_days=70,
        )
        first_response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')
        imported_id = first_response.data['crop']['id']
        imported = Crop.objects.get(id=imported_id)
        imported.notes = 'Local edit'
        imported.save()
        self.assertTrue(Crop.objects.get(id=imported_id).is_modified_from_source)

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/import/',
            {'mode': 'update'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['operation'], 'updated')
        self.assertEqual(Crop.objects.filter(source_public_crop=public_crop).count(), 1)
        imported.refresh_from_db()
        self.assertEqual(imported.notes, public_crop.notes)
        self.assertFalse(imported.is_modified_from_source)

    def test_species_linked_variety_can_still_be_reimported_as_new(self):
        species = CropSpecies.objects.create(name='Variety copy species')
        PublicCrop.objects.create(
            name=species.name, crop_species=species, status='published', created_by=self.user,
        )
        entry = PublicCrop.objects.create(
            name='Variety copy species', variety='Copy variety',
            crop_species=species, status='published', created_by=self.user,
        )
        url = f'/openfarmplanner/api/public-crops/{entry.pk}/import/'
        first = self.client.post(url, {}, format='json')
        self.assertEqual(first.status_code, 201, first.data)
        duplicate = self.client.post(url, {'mode': 'new'}, format='json')
        self.assertEqual(duplicate.status_code, 201, duplicate.data)
        self.assertNotEqual(first.data['crop']['id'], duplicate.data['crop']['id'])
        generals = Crop.objects.filter(project=self.project, crop_species=species, variety='')
        self.assertEqual(generals.count(), 1)

    def test_reimporting_with_mode_new_creates_a_uniquely_named_copy(self):
        public_crop = PublicCrop.objects.create(
            name='Carrot',
            variety='Nantes',
            status='published',
            created_by=self.user,
            growth_duration_days=70,
        )
        first_response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')
        imported_id = first_response.data['crop']['id']
        imported = Crop.objects.get(id=imported_id)
        imported.notes = 'Local edit'
        imported.save()

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/import/',
            {'mode': 'new'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data['operation'], 'created')
        new_crop_id = response.data['crop']['id']
        self.assertNotEqual(new_crop_id, imported_id)
        new_crop = Crop.objects.get(id=new_crop_id)
        self.assertEqual(new_crop.name, 'Carrot (2)')
        self.assertEqual(new_crop.variety, 'Nantes')
        self.assertEqual(Crop.objects.filter(source_public_crop=public_crop).count(), 2)
        # The original, locally-edited crop is untouched.
        imported.refresh_from_db()
        self.assertEqual(imported.notes, 'Local edit')

    def test_public_library_list_requires_authentication(self):
        self.client.force_authenticate(user=None)
        response = self.client.get('/openfarmplanner/api/public-crops/')
        self.assertIn(response.status_code, {status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN})

    def test_public_library_list_returns_matching_results(self):
        PublicCrop.objects.create(name='Tomato', variety='Roma', status='published', created_by=self.user)
        PublicCrop.objects.create(name='Bean', variety='Neckargold', status='published', created_by=self.user)

        response = self.client.get('/openfarmplanner/api/public-crops/?q=Roma')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(response.data['results']), 1)
        self.assertEqual(response.data['results'][0]['name'], 'Tomato')

    def test_public_crop_serializes_thousand_kernel_weight_as_number_not_string(self):
        public_crop = PublicCrop.objects.create(
            name='Bean',
            variety='Neckargold',
            status='published',
            created_by=self.user,
            thousand_kernel_weight_g=Decimal('472.00'),
        )

        response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['thousand_kernel_weight_g'], 472.0)
        self.assertNotIsInstance(response.data['thousand_kernel_weight_g'], str)

    def test_authenticated_user_can_create_topic_and_reply_on_public_crop(self):
        public_crop = PublicCrop.objects.create(name='Tomato', variety='Roma', status='published', created_by=self.user)

        create_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-topics/',
            {'title': 'Growth period', 'body': 'Works well under cover in spring.'},
            format='json',
        )
        self.assertEqual(create_response.status_code, status.HTTP_201_CREATED, create_response.data)
        topic = PublicCropDiscussionTopic.objects.get()
        first_comment = topic.comments.get()
        reply_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-topics/{topic.id}/comments/',
            {'body': 'Agreed.', 'parent': first_comment.id},
            format='json',
        )

        self.assertEqual(reply_response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(PublicCropDiscussionComment.objects.count(), 2)
        self.assertEqual(reply_response.data['parent'], first_comment.id)

    def test_discussion_relation_validation_uses_structured_codes(self):
        public_crop = PublicCrop.objects.create(name='Tomato', variety='Roma', status='published', created_by=self.user)
        other_crop = PublicCrop.objects.create(name='Bean', variety='Neckargold', status='published', created_by=self.user)
        foreign_revision = PublicCropRevision.objects.create(public_crop=other_crop, version=1, action='created', snapshot={})

        revision_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-topics/',
            {'title': 'Wrong version', 'body': 'Question', 'revision': foreign_revision.id},
            format='json',
        )
        self.assertEqual(revision_response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(revision_response.data['code'], 'revision_not_owned_by_public_crop')
        self.assertIn('revision', revision_response.data)

        topic = PublicCropDiscussionTopic.objects.create(public_crop=public_crop, title='Target topic', created_by=self.user)
        foreign_topic = PublicCropDiscussionTopic.objects.create(public_crop=public_crop, title='Other topic', created_by=self.user)
        foreign_parent = PublicCropDiscussionComment.objects.create(topic=foreign_topic, body='Foreign parent', created_by=self.user)
        parent_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-topics/{topic.id}/comments/',
            {'body': 'Reply', 'parent': foreign_parent.id},
            format='json',
        )
        self.assertEqual(parent_response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(parent_response.data['code'], 'parent_comment_not_owned_by_topic')
        self.assertIn('parent', parent_response.data)

    def test_nested_discussion_replies_keep_their_exact_parent(self):
        public_crop = PublicCrop.objects.create(name='Tomato', variety='Roma', status='published', created_by=self.user)
        topic = PublicCropDiscussionTopic.objects.create(public_crop=public_crop, title='Nested replies', created_by=self.user)
        comment_a = PublicCropDiscussionComment.objects.create(topic=topic, body='A', created_by=self.user)

        response_b = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-topics/{topic.id}/comments/',
            {'body': 'B', 'parent': comment_a.id},
            format='json',
        )
        response_c = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-topics/{topic.id}/comments/',
            {'body': 'C', 'parent': response_b.data['id']},
            format='json',
        )
        response_d = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-topics/{topic.id}/comments/',
            {'body': 'D', 'parent': comment_a.id},
            format='json',
        )

        self.assertEqual(response_b.status_code, status.HTTP_201_CREATED, response_b.data)
        self.assertEqual(response_c.status_code, status.HTTP_201_CREATED, response_c.data)
        self.assertEqual(response_d.status_code, status.HTTP_201_CREATED, response_d.data)
        self.assertEqual(response_b.data['parent'], comment_a.id)
        self.assertEqual(response_c.data['parent'], response_b.data['id'])
        self.assertEqual(response_d.data['parent'], comment_a.id)

    def test_discussion_topics_include_activity_preview_and_are_sorted_by_activity(self):
        public_crop = PublicCrop.objects.create(name='Tomato', variety='Roma', status='published', created_by=self.user)
        older_topic = PublicCropDiscussionTopic.objects.create(public_crop=public_crop, title='Older topic', created_by=self.user)
        newer_topic = PublicCropDiscussionTopic.objects.create(public_crop=public_crop, title='Active topic', created_by=self.user)
        now = timezone.now()
        older_comment = PublicCropDiscussionComment.objects.create(topic=older_topic, body='Older preview', created_by=self.user)
        first_newer_comment = PublicCropDiscussionComment.objects.create(topic=newer_topic, body='First active comment', created_by=self.user)
        latest_newer_comment = PublicCropDiscussionComment.objects.create(topic=newer_topic, body='Latest active preview', created_by=self.user)
        PublicCropDiscussionComment.objects.filter(pk=older_comment.pk).update(created_at=now - timedelta(days=2))
        PublicCropDiscussionComment.objects.filter(pk=first_newer_comment.pk).update(created_at=now - timedelta(days=1))
        PublicCropDiscussionComment.objects.filter(pk=latest_newer_comment.pk).update(created_at=now)

        response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-topics/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual([topic['title'] for topic in response.data], ['Active topic', 'Older topic'])
        self.assertEqual(response.data[0]['comment_count'], 2)
        self.assertEqual(response.data[0]['last_comment_preview'], 'Latest active preview')
        self.assertIsNotNone(response.data[0]['last_activity_at'])

    def test_discussion_topics_hide_threads_without_visible_comments(self):
        public_crop = PublicCrop.objects.create(name='Tomato', variety='Roma', status='published', created_by=self.user)
        visible_topic = PublicCropDiscussionTopic.objects.create(public_crop=public_crop, title='Visible topic', created_by=self.user)
        deleted_topic = PublicCropDiscussionTopic.objects.create(public_crop=public_crop, title='Deleted topic', created_by=self.user)
        PublicCropDiscussionComment.objects.create(topic=visible_topic, body='Still visible', created_by=self.user)
        PublicCropDiscussionComment.objects.create(
            topic=deleted_topic,
            body='',
            created_by=self.user,
            deleted_at=timezone.now(),
            deleted_by=self.user,
        )

        response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-topics/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual([topic['title'] for topic in response.data], ['Visible topic'])
        self.assertEqual(response.data[0]['comment_count'], 1)

    def test_anonymous_user_can_read_but_cannot_create_discussions(self):
        public_crop = PublicCrop.objects.create(name='Tomato', variety='Roma', status='published', created_by=self.user)
        self.client.force_authenticate(user=None)
        list_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-topics/')
        create_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-topics/',
            {'title': 'Anonymous', 'body': 'Not allowed'},
            format='json',
        )
        self.assertEqual(list_response.status_code, status.HTTP_200_OK)
        self.assertIn(create_response.status_code, {status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN})

    def test_guest_demo_user_can_read_but_cannot_create_public_discussions(self):
        public_crop = PublicCrop.objects.create(name='Lettuce', variety='Bijella', status='published', created_by=self.user)
        demo_session = create_guest_demo_session()
        self.client.force_authenticate(user=demo_session.user)

        list_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-topics/')
        create_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-topics/',
            {'title': 'Demo topic', 'body': 'Demo text'},
            format='json',
        )

        self.assertEqual(list_response.status_code, status.HTTP_200_OK)
        self.assertEqual(create_response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(create_response.data['code'], 'guest_demo_restricted')
        self.assertFalse(PublicCropDiscussionTopic.objects.filter(public_crop=public_crop).exists())

    def test_comment_owner_can_edit_and_soft_delete_but_other_user_cannot(self):
        public_crop = PublicCrop.objects.create(name='Tomato', variety='Roma', status='published', created_by=self.user)
        topic = PublicCropDiscussionTopic.objects.create(public_crop=public_crop, title='Spacing', created_by=self.user)
        root_comment = PublicCropDiscussionComment.objects.create(topic=topic, body='Original root', created_by=self.user)
        comment = PublicCropDiscussionComment.objects.create(topic=topic, parent=root_comment, body='Original reply', created_by=self.user)
        child_comment = PublicCropDiscussionComment.objects.create(topic=topic, parent=comment, body='Reply child', created_by=self.user)
        other_user = User.objects.create_user(username='comment-other', password='testpass')
        self.client.force_authenticate(other_user)
        forbidden = self.client.patch(f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-comments/{comment.id}/', {'body': 'Changed'}, format='json')
        self.assertEqual(forbidden.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(forbidden.data['code'], 'comment_owner_required')
        self.client.force_authenticate(self.user)
        edited = self.client.patch(f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-comments/{comment.id}/', {'body': 'Changed'}, format='json')
        deleted = self.client.delete(f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-comments/{comment.id}/')
        comment.refresh_from_db()
        self.assertEqual(edited.status_code, status.HTTP_200_OK)
        self.assertTrue(edited.data['is_edited'])
        self.assertEqual(deleted.status_code, status.HTTP_204_NO_CONTENT)
        self.assertIsNotNone(comment.deleted_at)
        self.assertEqual(comment.body, '')
        deleted_edit = self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-comments/{comment.id}/',
            {'body': 'Changed again'},
            format='json',
        )
        self.assertEqual(deleted_edit.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(deleted_edit.data['code'], 'deleted_comment_not_editable')
        list_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-topics/{topic.id}/comments/')
        self.assertEqual(list_response.status_code, status.HTTP_200_OK)
        deleted_comment_payload = next(item for item in list_response.data if item['id'] == comment.id)
        self.assertEqual(deleted_comment_payload['deletion_kind'], 'author')
        child_comment.refresh_from_db()
        self.assertEqual(child_comment.parent_id, comment.id)

    def _create_foreign_discussion(self):
        author = User.objects.create_user(username='comment-author', password='testpass')
        public_crop = PublicCrop.objects.create(name='Tomato', variety='Roma', status='published', created_by=author)
        topic = PublicCropDiscussionTopic.objects.create(public_crop=public_crop, title='Rights', created_by=author)
        root_comment = PublicCropDiscussionComment.objects.create(topic=topic, body='Author root', created_by=author)
        reply = PublicCropDiscussionComment.objects.create(topic=topic, parent=root_comment, body='Author reply', created_by=author)
        return author, public_crop, topic, root_comment, reply

    def _comment_url(self, public_crop, comment):
        return f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-comments/{comment.id}/'

    def test_comment_edit_cannot_move_the_reply_under_another_comment(self):
        author, public_crop, _topic, root, reply = self._create_foreign_discussion()
        foreign_root = self._create_root_comment_elsewhere()
        self.client.force_authenticate(author)

        for parent in (foreign_root.id, reply.id):
            with self.subTest(parent=parent):
                response = self.client.patch(
                    self._comment_url(public_crop, reply),
                    {'body': 'Edited body', 'parent': parent},
                    format='json',
                )

                self.assertEqual(response.status_code, status.HTTP_200_OK)
                self.assertEqual(response.data['parent'], root.id)
                reply.refresh_from_db()
                self.assertEqual((reply.parent_id, reply.body), (root.id, 'Edited body'))

    def _create_root_comment_elsewhere(self):
        other = User.objects.create_user(username='comment-elsewhere', password='testpass')
        other_crop = PublicCrop.objects.create(
            name='Bean', variety='Borlotti', status='published', created_by=other,
        )
        other_topic = PublicCropDiscussionTopic.objects.create(
            public_crop=other_crop, title='Other', created_by=other,
        )
        return PublicCropDiscussionComment.objects.create(
            topic=other_topic, body='Other root', created_by=other,
        )

    def test_comment_author_can_edit_and_delete_own_comment(self):
        author, public_crop, _topic, _root, reply = self._create_foreign_discussion()
        self.client.force_authenticate(author)

        edited = self.client.patch(self._comment_url(public_crop, reply), {'body': 'Changed'}, format='json')
        deleted = self.client.delete(self._comment_url(public_crop, reply))

        reply.refresh_from_db()
        self.assertEqual(edited.status_code, status.HTTP_200_OK)
        self.assertEqual(deleted.status_code, status.HTTP_204_NO_CONTENT)
        self.assertEqual(reply.body, '')
        self.assertEqual(reply.deleted_by_id, author.id)

    def test_other_user_cannot_edit_or_delete_foreign_comment(self):
        _author, public_crop, _topic, _root, reply = self._create_foreign_discussion()
        self.client.force_authenticate(User.objects.create_user(username='comment-stranger', password='testpass'))

        edited = self.client.patch(self._comment_url(public_crop, reply), {'body': 'Changed'}, format='json')
        deleted = self.client.delete(self._comment_url(public_crop, reply))

        reply.refresh_from_db()
        self.assertEqual(edited.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(edited.data['code'], 'comment_owner_required')
        self.assertEqual(deleted.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(reply.body, 'Author reply')
        self.assertIsNone(reply.deleted_at)

    def test_moderator_cannot_edit_foreign_comment(self):
        _author, public_crop, _topic, _root, reply = self._create_foreign_discussion()
        for flags in ({'is_staff': True}, {'is_superuser': True}):
            moderator = User.objects.create_user(username=f'comment-mod-{next(iter(flags))}', password='testpass', **flags)
            self.client.force_authenticate(moderator)

            response = self.client.patch(self._comment_url(public_crop, reply), {'body': 'Moderated'}, format='json')

            reply.refresh_from_db()
            self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
            self.assertEqual(response.data['code'], 'comment_owner_required')
            self.assertEqual(reply.body, 'Author reply')
            self.assertIsNone(reply.edited_at)

    def test_moderator_removal_keeps_original_text_but_hides_it(self):
        _author, public_crop, topic, root_comment, _reply = self._create_foreign_discussion()
        moderator = User.objects.create_user(username='comment-moderator', password='testpass', is_staff=True)
        self.client.force_authenticate(moderator)

        response = self.client.delete(self._comment_url(public_crop, root_comment))

        root_comment.refresh_from_db()
        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        self.assertIsNotNone(root_comment.deleted_at)
        self.assertEqual(root_comment.deleted_by_id, moderator.id)
        self.assertEqual(root_comment.body, 'Author root')
        for viewer in (moderator, None):
            self.client.force_authenticate(viewer)
            list_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-topics/{topic.id}/comments/')
            payload = next(item for item in list_response.data if item['id'] == root_comment.id)
            self.assertEqual(payload['body'], '')
            self.assertEqual(payload['deletion_kind'], 'moderator')
            self.assertFalse(payload['can_moderate'])

    def test_anonymous_user_cannot_edit_or_delete_comment(self):
        _author, public_crop, _topic, _root, reply = self._create_foreign_discussion()
        self.client.force_authenticate(None)

        edited = self.client.patch(self._comment_url(public_crop, reply), {'body': 'Changed'}, format='json')
        deleted = self.client.delete(self._comment_url(public_crop, reply))

        reply.refresh_from_db()
        self.assertEqual(edited.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(deleted.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(reply.body, 'Author reply')
        self.assertIsNone(reply.deleted_at)

    def test_comment_action_flags_per_role(self):
        author, public_crop, topic, _root, reply = self._create_foreign_discussion()
        moderator = User.objects.create_user(username='comment-flag-mod', password='testpass', is_staff=True)
        stranger = User.objects.create_user(username='comment-flag-stranger', password='testpass')
        expected = {
            author: (True, True, False),
            moderator: (False, False, True),
            stranger: (False, False, False),
            None: (False, False, False),
        }
        for viewer, (can_edit, can_delete, can_moderate) in expected.items():
            self.client.force_authenticate(viewer)
            response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-topics/{topic.id}/comments/')
            payload = next(item for item in response.data if item['id'] == reply.id)
            self.assertEqual(
                (payload['can_edit'], payload['can_delete'], payload['can_moderate']),
                (can_edit, can_delete, can_moderate),
                msg=f'viewer={viewer}',
            )

    def test_comment_owner_can_delete_root_discussion_post_without_visible_replies(self):
        public_crop = PublicCrop.objects.create(name='Tomato', variety='Roma', status='published', created_by=self.user)
        topic = PublicCropDiscussionTopic.objects.create(public_crop=public_crop, title='Root delete', created_by=self.user)
        root_comment = PublicCropDiscussionComment.objects.create(topic=topic, body='Root content', created_by=self.user)

        response = self.client.delete(f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-comments/{root_comment.id}/')

        root_comment.refresh_from_db()
        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        self.assertIsNotNone(root_comment.deleted_at)
        self.assertEqual(root_comment.body, '')

        topics_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-topics/')
        self.assertEqual(topics_response.status_code, status.HTTP_200_OK)
        self.assertEqual(topics_response.data, [])

    def test_comment_owner_cannot_delete_root_discussion_post_with_visible_replies(self):
        public_crop = PublicCrop.objects.create(name='Tomato', variety='Roma', status='published', created_by=self.user)
        topic = PublicCropDiscussionTopic.objects.create(public_crop=public_crop, title='Root guard', created_by=self.user)
        root_comment = PublicCropDiscussionComment.objects.create(topic=topic, body='Root content', created_by=self.user)
        PublicCropDiscussionComment.objects.create(topic=topic, parent=root_comment, body='Visible reply', created_by=self.user)

        response = self.client.delete(f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-comments/{root_comment.id}/')

        root_comment.refresh_from_db()
        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'visible_replies_exist')
        self.assertIsNone(root_comment.deleted_at)
        self.assertEqual(root_comment.body, 'Root content')

    def test_comment_owner_can_delete_root_discussion_post_when_replies_are_deleted(self):
        public_crop = PublicCrop.objects.create(name='Tomato', variety='Roma', status='published', created_by=self.user)
        topic = PublicCropDiscussionTopic.objects.create(public_crop=public_crop, title='Deleted replies', created_by=self.user)
        root_comment = PublicCropDiscussionComment.objects.create(topic=topic, body='Root content', created_by=self.user)
        deleted_reply = PublicCropDiscussionComment.objects.create(
            topic=topic,
            parent=root_comment,
            body='',
            created_by=self.user,
            deleted_at=timezone.now(),
            deleted_by=self.user,
        )

        response = self.client.delete(f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-comments/{root_comment.id}/')

        root_comment.refresh_from_db()
        deleted_reply.refresh_from_db()
        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        self.assertIsNotNone(root_comment.deleted_at)
        self.assertEqual(deleted_reply.parent_id, root_comment.id)

    def test_comment_permissions_mark_root_delete_unavailable_for_owner(self):
        public_crop = PublicCrop.objects.create(name='Tomato', variety='Roma', status='published', created_by=self.user)
        topic = PublicCropDiscussionTopic.objects.create(public_crop=public_crop, title='Permissions', created_by=self.user)
        root_comment = PublicCropDiscussionComment.objects.create(topic=topic, body='Root content', created_by=self.user)
        reply = PublicCropDiscussionComment.objects.create(topic=topic, parent=root_comment, body='Reply content', created_by=self.user)

        response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-topics/{topic.id}/comments/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        by_id = {comment['id']: comment for comment in response.data}
        self.assertTrue(by_id[root_comment.id]['can_edit'])
        self.assertFalse(by_id[root_comment.id]['can_delete'])
        self.assertEqual(by_id[root_comment.id]['delete_blocked_reason'], 'visible_replies')
        self.assertTrue(by_id[reply.id]['can_delete'])

    def test_topic_keeps_exact_revision_when_new_versions_are_created(self):
        public_crop = PublicCrop.objects.create(name='Tomato', variety='Roma', status='published', created_by=self.user, version=1)
        revision = PublicCropRevision.objects.create(public_crop=public_crop, version=1, action='created', snapshot={})
        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-topics/',
            {'title': 'Version-specific question', 'body': 'About version one', 'revision': revision.id},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        public_crop.version = 2
        public_crop.save(update_fields=['version'])
        PublicCropRevision.objects.create(public_crop=public_crop, version=2, action='updated', snapshot={})
        topic = PublicCropDiscussionTopic.objects.get()
        self.assertEqual(topic.revision_id, revision.id)
        self.assertEqual(topic.revision.version, 1)

    def test_public_library_moderator_can_soft_delete_foreign_comment(self):
        public_crop = PublicCrop.objects.create(name='Tomato', variety='Roma', status='published', created_by=self.user)
        topic = PublicCropDiscussionTopic.objects.create(public_crop=public_crop, title='Moderation', created_by=self.user)
        comment = PublicCropDiscussionComment.objects.create(topic=topic, body='Problematic', created_by=self.user)
        moderator = User.objects.create_user(username='discussion-moderator', password='testpass')
        grant_public_library_moderator_access(moderator)
        self.client.force_authenticate(moderator)
        response = self.client.delete(f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-comments/{comment.id}/')
        comment.refresh_from_db()
        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        self.assertIsNotNone(comment.deleted_at)
        list_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-topics/{topic.id}/comments/')
        self.assertEqual(list_response.status_code, status.HTTP_200_OK)
        self.assertEqual(list_response.data[0]['deletion_kind'], 'moderator')

    def test_public_library_moderator_can_soft_delete_root_discussion_post(self):
        public_crop = PublicCrop.objects.create(name='Tomato', variety='Roma', status='published', created_by=self.user)
        topic = PublicCropDiscussionTopic.objects.create(public_crop=public_crop, title='Moderation root', created_by=self.user)
        root_comment = PublicCropDiscussionComment.objects.create(topic=topic, body='Root content', created_by=self.user)
        reply = PublicCropDiscussionComment.objects.create(topic=topic, parent=root_comment, body='Reply content', created_by=self.user)
        moderator = User.objects.create_user(username='discussion-root-moderator', password='testpass')
        grant_public_library_moderator_access(moderator)
        self.client.force_authenticate(moderator)

        response = self.client.delete(f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-comments/{root_comment.id}/')

        root_comment.refresh_from_db()
        reply.refresh_from_db()
        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        self.assertIsNotNone(root_comment.deleted_at)
        self.assertEqual(root_comment.body, 'Root content')
        self.assertEqual(reply.parent_id, root_comment.id)
        list_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/discussion-topics/{topic.id}/comments/')
        self.assertEqual(list_response.status_code, status.HTTP_200_OK)
        by_id = {comment['id']: comment for comment in list_response.data}
        self.assertEqual(by_id[root_comment.id]['deletion_kind'], 'moderator')
        self.assertEqual(by_id[reply.id]['parent'], root_comment.id)

    def test_unauthenticated_user_cannot_edit_public_crop(self):
        public_crop = PublicCrop.objects.create(name='Tomato', variety='Roma', status='published', created_by=self.user)
        self.client.force_authenticate(user=None)

        response = self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            {'notes': 'Anonymous edit'},
            format='json',
        )

        self.assertIn(response.status_code, {status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN})
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.notes, '')

    def test_moderator_can_edit_foreign_public_crop_and_version_is_recorded(self):
        grant_public_library_moderator_access(self.user)
        other_user = User.objects.create_user(username='foreign-author', email='foreign@example.com', password='testpass', is_active=True)
        public_crop = PublicCrop.objects.create(
            name='Tomato',
            variety='Roma',
            status='published',
            created_by=other_user,
            notes='Original notes',
            version=1,
        )

        response = self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            {
                'base_version': 1,
                'notes': 'Community-improved notes',
                'growth_duration_days': 68,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.notes, 'Community-improved notes')
        self.assertEqual(public_crop.growth_duration_days, 68)
        self.assertEqual(public_crop.version, 2)
        revisions = list(PublicCropRevision.objects.filter(public_crop=public_crop).order_by('version'))
        self.assertEqual([revision.version for revision in revisions], [1, 2])
        self.assertEqual(revisions[0].snapshot['notes'], 'Original notes')
        self.assertEqual(revisions[1].created_by, self.user)
        self.assertIn(
            {'field': 'notes', 'old_value': 'Original notes', 'new_value': 'Community-improved notes'},
            revisions[1].changed_fields,
        )

    def test_library_edit_refuses_out_of_range_values_and_keeps_the_entry(self):
        """Library edits use the crop value ranges (#1252, O4)."""
        grant_public_library_moderator_access(self.user)
        entry = PublicCrop.objects.create(
            name='Tomato', variety='Ranged', status='published', growth_duration_days=60,
            version=1,
        )
        url = f'/openfarmplanner/api/public-crops/{entry.id}/'

        for field, value, code in (
            ('growth_duration_days', -1, 'min_value'),
            ('harvest_duration_days', 3651, 'max_value'),
            ('row_spacing_m', '-0.1', 'min_value'),
            ('pests_diseases', 'x' * 10_001, 'max_length'),
        ):
            with self.subTest(field=field):
                response = self.client.patch(
                    url, {'base_version': 1, field: value}, format='json',
                )

                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
                self.assertEqual(response.data[field][0].code, code)
                entry.refresh_from_db()
                self.assertEqual((entry.version, entry.growth_duration_days), (1, 60))

    def test_library_edit_may_repeat_a_stored_out_of_range_value(self):
        grant_public_library_moderator_access(self.user)
        entry = PublicCrop.objects.create(
            name='Tomato', variety='Legacy', status='published', version=1,
        )
        PublicCrop.objects.filter(pk=entry.pk).update(growth_duration_pre_cultivation_days=4000)
        url = f'/openfarmplanner/api/public-crops/{entry.id}/'

        response = self.client.patch(url, {
            'base_version': 1, GROWTH_FIELD: 4000, 'notes': 'Kept duration',
        }, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        entry.refresh_from_db()
        self.assertEqual((entry.notes, entry.growth_duration_days), ('Kept duration', 4000))

    def test_importing_an_out_of_range_entry_is_refused(self):
        """A new crop is not created from a library value the crop ranges refuse (#1252, O4)."""
        entry = PublicCrop.objects.create(
            name='Ranged import', status='published', created_by=self.user,
            growth_duration_days=80,
        )
        PublicCrop.objects.filter(pk=entry.pk).update(growth_duration_pre_cultivation_days=4000)

        created = self.client.post(
            f'/openfarmplanner/api/public-crops/{entry.pk}/import/',
            {'link_to_library': False, 'base_version': 1}, format='json',
        )

        self.assertEqual(created.status_code, status.HTTP_400_BAD_REQUEST, created.data)
        self.assertFalse(Crop.objects.filter(project=self.project, name='Ranged import').exists())

    def test_pulling_an_out_of_range_value_keeps_the_project_value_and_pulls_the_rest(self):
        """Such a field is not pullable; the previews name it (coordinator decision 2026-12-24)."""
        entry = PublicCrop.objects.create(
            name='Ranged pull', status='published', created_by=self.user,
            growth_duration_days=80, harvest_duration_days=20,
        )
        linked = Crop.objects.create(
            project=self.project, name='Ranged pull', growth_duration_days=80,
            harvest_duration_days=20, source_public_crop=entry, source_public_version=1,
        )
        PublicCrop.objects.filter(pk=entry.pk).update(
            version=2, growth_duration_pre_cultivation_days=4000, harvest_duration_days=30,
        )
        crop_url = f'/openfarmplanner/api/crops/{linked.pk}'

        update_preview = self.client.get(f'{crop_url}/public-update/')
        sync_preview = self.client.get(f'{crop_url}/public-sync/?public_crop_id={entry.pk}')

        self.assertEqual(update_preview.status_code, status.HTTP_200_OK, update_preview.data)
        reasons = {c['field']: c['pull_blocked_reason'] for c in update_preview.data['changes']}
        self.assertEqual(reasons[GROWTH_FIELD], 'library_value_out_of_range')
        self.assertIsNone(reasons['harvest_duration_days'])
        self.assertEqual(sync_preview.status_code, status.HTTP_200_OK, sync_preview.data)
        sync_reasons = {c['field']: c['pull_blocked_reason'] for c in sync_preview.data['changes']}
        self.assertEqual(sync_reasons[GROWTH_FIELD], 'library_value_out_of_range')

        pulled = self.client.post(
            f'/openfarmplanner/api/public-crops/{entry.pk}/import/',
            {'mode': 'update', 'base_version': 2}, format='json',
        )

        self.assertEqual(pulled.status_code, status.HTTP_200_OK, pulled.data)
        linked.refresh_from_db()
        self.assertEqual((linked.growth_duration_days, linked.harvest_duration_days), (80, 30))
        self.assertEqual(linked.source_public_version, 2)
        self.assertTrue(linked.is_modified_from_source)

    def test_a_field_by_field_pull_skips_an_out_of_range_value(self):
        entry = PublicCrop.objects.create(
            name='Ranged sync', status='published', created_by=self.user,
            growth_duration_days=80, harvest_duration_days=20,
        )
        linked = Crop.objects.create(
            project=self.project, name='Ranged sync', growth_duration_days=80,
            harvest_duration_days=20, source_public_crop=entry, source_public_version=1,
        )
        PublicCrop.objects.filter(pk=entry.pk).update(
            version=2, growth_duration_pre_cultivation_days=4000, harvest_duration_days=30,
        )

        response = self.client.post(f'/openfarmplanner/api/crops/{linked.pk}/public-sync/', {
            'public_crop_id': entry.pk, 'base_version': 2,
            'pull_fields': [GROWTH_FIELD, 'harvest_duration_days'], 'push_fields': [],
        }, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        linked.refresh_from_db()
        self.assertEqual((linked.growth_duration_days, linked.harvest_duration_days), (80, 30))
        self.assertTrue(linked.is_modified_from_source)

    def test_public_crop_direct_edit_rejects_name_changes(self):
        """`name` (the crop) stays fixed after publication; only `variety` may be corrected."""
        grant_public_library_moderator_access(self.user)
        public_crop = PublicCrop.objects.create(
            name='Tomato',
            variety='Roma',
            status='published',
            created_by=self.user,
            notes='Original notes',
            version=1,
        )

        response = self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            {
                'base_version': 1,
                'name': 'Cherry tomato',
                'notes': 'Edited notes',
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.name, 'Tomato')
        self.assertEqual(public_crop.variety, 'Roma')
        self.assertEqual(public_crop.notes, 'Original notes')

    def test_public_crop_direct_edit_allows_admin_variety_rename(self):
        self.user.is_staff = True
        self.user.save(update_fields=['is_staff'])
        public_crop = PublicCrop.objects.create(
            name='Tomato',
            variety='Roma',
            status='published',
            created_by=self.user,
            version=1,
        )

        response = self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            {'base_version': 1, 'variety': 'Roma VF'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['variety'], 'Roma VF')
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.variety, 'Roma VF')
        self.assertEqual(public_crop.variety_normalized, 'roma vf')
        self.assertEqual(public_crop.version, 2)
        revision = PublicCropRevision.objects.get(public_crop=public_crop, version=2)
        self.assertIn(
            {'field': 'variety', 'old_value': 'Roma', 'new_value': 'Roma VF'},
            revision.changed_fields,
        )

    def test_public_crop_direct_edit_rejects_non_admin_variety_rename(self):
        grant_public_library_moderator_access(self.user)
        public_crop = PublicCrop.objects.create(
            name='Tomato', variety='Roma', status='published', created_by=self.user, version=1,
        )

        response = self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            {'base_version': 1, 'variety': 'Roma VF'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(response.data['code'], 'public_crop_identity_admin_required')
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.variety, 'Roma')
        self.assertEqual(public_crop.version, 1)

    def test_public_crop_direct_edit_rejects_variety_rename_that_collides_with_existing_entry(self):
        self.user.is_staff = True
        self.user.save(update_fields=['is_staff'])
        tomato_species = CropSpecies.objects.create(name='Tomato')
        PublicCrop.objects.create(
            name='Tomato', variety='San Marzano', status='published', created_by=self.user,
            crop_species=tomato_species,
        )
        public_crop = PublicCrop.objects.create(
            name='Tomato', variety='Roma', status='published', created_by=self.user,
            crop_species=tomato_species, version=1,
        )

        response = self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            {'base_version': 1, 'variety': 'San Marzano'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'public_crop_variety_conflict')
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.variety, 'Roma')
        self.assertEqual(public_crop.version, 1)

    def test_public_crop_versions_endpoint_returns_author_time_and_diff(self):
        grant_public_library_moderator_access(self.user)
        public_crop = PublicCrop.objects.create(
            name='Tomato',
            variety='Roma',
            status='published',
            created_by=self.user,
            notes='Original notes',
            version=1,
        )
        self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            {'base_version': 1, 'notes': 'Updated notes'},
            format='json',
        )

        response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/versions/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data[0]['version'], 2)
        self.assertIsNotNone(response.data[0]['created_at'])
        self.assertEqual(response.data[0]['changed_fields'][0]['field'], 'notes')
        self.assertEqual(response.data[0]['changed_fields'][0]['old_value'], 'Original notes')
        self.assertEqual(response.data[0]['changed_fields'][0]['new_value'], 'Updated notes')

    def test_revert_creates_new_version_without_deleting_history(self):
        grant_public_library_moderator_access(self.user)
        public_crop = PublicCrop.objects.create(
            name='Tomato',
            variety='Roma',
            status='published',
            created_by=self.user,
            notes='Version 1 notes',
            version=1,
        )
        edit_response = self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            {'base_version': 1, 'notes': 'Version 2 notes'},
            format='json',
        )
        self.assertEqual(edit_response.status_code, status.HTTP_200_OK)

        revert_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/revert/',
            {'version': 1, 'base_version': 2},
            format='json',
        )

        self.assertEqual(revert_response.status_code, status.HTTP_200_OK)
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.notes, 'Version 1 notes')
        self.assertEqual(public_crop.version, 3)
        revisions = PublicCropRevision.objects.filter(public_crop=public_crop).order_by('version')
        self.assertEqual(revisions.count(), 3)
        self.assertEqual(revisions.last().action, PublicCropRevision.ACTION_RESTORED)
        self.assertEqual(revisions.last().restored_from_version, 1)

    def test_revert_maps_the_free_text_family_of_an_old_version(self):
        grant_public_library_moderator_access(self.user)
        public_crop = PublicCrop.objects.create(
            name='Tomato', variety='Roma', status='published', created_by=self.user,
            notes='v1', version=1,
        )
        self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            {'base_version': 1, 'notes': 'v2'},
            format='json',
        )
        # Versions saved before the plant-family list stored free text.
        old_revision = PublicCropRevision.objects.get(public_crop=public_crop, version=1)
        old_revision.snapshot = {**old_revision.snapshot, 'crop_family': 'Nachtschattengewächse'}
        old_revision.save(update_fields=['snapshot'])

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/revert/',
            {'version': 1, 'base_version': 2},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.crop_family_id, 'Solanaceae')
        self.assertEqual(response.data['crop_family'], 'Solanaceae')

    def _published_crop_for_restore(self):
        crop = PublicCrop.objects.create(
            name='Synthetic restoration crop', variety='Roma', status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.user, notes='Earlier note', original_language_code='en',
        )
        return update_public_crop_directly(public_crop=crop, user=self.user, data={
            'notes': 'Current note',
        })

    def _request_new_account_restore(self, crop, *, version=1, base_version=2):
        new_user = User.objects.create_user(username='new-restore-contributor', is_active=True)
        self.client.force_authenticate(user=new_user)
        return self.client.post(
            f'/openfarmplanner/api/public-crops/{crop.pk}/revert/',
            {'version': version, 'base_version': base_version}, format='json',
        )

    def test_new_account_restore_waits_for_a_moderator_and_records_the_source_version(self):
        crop = self._published_crop_for_restore()
        response = self._request_new_account_restore(crop)
        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED, response.data)
        proposal = crop.change_proposals.get()
        self.assertEqual(response.data['restore_version'], 1)
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(proposal.proposed_data['notes'], 'Earlier note')
        crop.refresh_from_db()
        self.assertEqual((crop.notes, crop.version, crop.revisions.count()), ('Current note', 2, 2))

        url = f'/openfarmplanner/api/public-crops/{crop.pk}/change-proposals/{proposal.pk}/approve/'
        self.assertEqual(self.client.post(url, {}, format='json').status_code, 403)
        moderator = self._make_moderator('restore-moderator')
        self.client.force_authenticate(user=moderator)
        approved = self.client.post(
            url, reviewed_approval(proposal.pk, review_note='Reviewed note'), format='json',
        )
        self.assertEqual(approved.status_code, status.HTTP_200_OK, approved.data)
        proposal.refresh_from_db()
        crop.refresh_from_db()
        self.assertEqual((proposal.status, proposal.reviewed_by), ('approved', moderator))
        self.assertEqual((crop.notes, crop.version), ('Earlier note', 3))
        revision = crop.revisions.get(version=3)
        self.assertEqual(revision.action, PublicCropRevision.ACTION_RESTORED)
        self.assertEqual(revision.restored_from_version, 1)
        self.assertEqual(revision.created_by, moderator)
        self.assertEqual(crop.revisions.count(), 3)

    def test_moderator_cannot_approve_a_restore_after_a_newer_edit(self):
        crop = self._published_crop_for_restore()
        queued = self._request_new_account_restore(crop)
        self.assertEqual(queued.status_code, status.HTTP_202_ACCEPTED, queued.data)
        proposal = crop.change_proposals.get()
        update_public_crop_directly(public_crop=crop, user=self.user, data={'notes': 'Later note'})
        self.client.force_authenticate(user=self._make_moderator('stale-restore-moderator'))
        url = f'/openfarmplanner/api/public-crops/{crop.pk}/change-proposals/{proposal.pk}/approve/'

        response = self.client.post(url, reviewed_approval(proposal.pk), format='json')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
        self.assertEqual(response.data['code'], 'stale_public_crop_version')
        proposal.refresh_from_db()
        crop.refresh_from_db()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual((crop.notes, crop.version, crop.revisions.count()), ('Later note', 3, 3))

    def test_new_account_restore_rejects_an_outdated_base_before_creating_a_proposal(self):
        crop = self._published_crop_for_restore()
        response = self._request_new_account_restore(crop, base_version=1)
        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
        self.assertEqual(response.data['code'], 'stale_public_crop_version')
        self.assertFalse(crop.change_proposals.exists())

    def test_new_account_cannot_queue_a_restore_that_changes_variety_identity(self):
        crop = self._published_crop_for_restore()
        admin = User.objects.create_user(username='restore-admin', is_staff=True, is_active=True)
        crop = update_public_crop_directly(
            public_crop=crop, user=admin, data={'variety': 'Roma VF'},
        )

        response = self._request_new_account_restore(crop, base_version=3)

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN, response.data)
        self.assertEqual(response.data['code'], 'public_crop_identity_admin_required')
        self.assertFalse(crop.change_proposals.exists())

    def test_version_restore_remains_unavailable_to_guest_and_token_clients(self):
        from farm.models import ProjectApiToken

        crop = self._published_crop_for_restore()
        guest = create_guest_demo_session(language_code='en')
        guest_client = APIClient()
        guest_client.force_authenticate(user=guest.user)
        _token, secret = ProjectApiToken.create_token(
            user=self.user, project=self.project, name='Test token',
            scope=ProjectApiToken.SCOPE_WRITE,
        )
        token_client = APIClient()
        token_client.credentials(HTTP_AUTHORIZATION=f'Bearer {secret}')
        url = f'/openfarmplanner/api/public-crops/{crop.pk}/revert/'
        payload = {'version': 1, 'base_version': 2}

        for client in (guest_client, token_client):
            response = client.post(url, payload, format='json')
            self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN, response.data)
        self.assertFalse(crop.change_proposals.exists())
        crop.refresh_from_db()
        self.assertEqual(crop.version, 2)

    def test_direct_edit_writes_crop_family_as_botanical_name(self):
        grant_public_library_moderator_access(self.user)
        public_crop = PublicCrop.objects.create(
            name='Tomato', variety='', status='published', created_by=self.user, version=1,
        )
        response = self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/?language=de',
            {'base_version': 1, 'crop_family': 'Solanaceae'},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['crop_family'], 'Solanaceae')
        self.assertEqual(response.data['crop_family_display_name'], 'Nachtschattengewächse')
        revision = PublicCropRevision.objects.get(public_crop=public_crop, version=2)
        self.assertEqual(revision.snapshot['crop_family'], 'Solanaceae')

        rejected = self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            {'base_version': 2, 'crop_family': 'Nachtschatten'},
            format='json',
        )
        self.assertEqual(rejected.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('Unknown plant family', str(rejected.data['crop_family'][0]))

    def test_public_library_round_trip_preserves_new_vascular_plant_family(self):
        grant_public_library_moderator_access(self.user)
        species = CropSpecies.objects.create(
            name='New Zealand spinach',
            scientific_name='Tetragonia tetragonioides',
            status=CropSpecies.STATUS_PUBLISHED,
        )
        public_crop = PublicCrop.objects.create(
            name='New Zealand spinach',
            variety='',
            crop_species=species,
            status='published',
            created_by=self.user,
            version=1,
        )
        edited = self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/?language=nl',
            {'base_version': 1, 'crop_family': 'Aizoaceae'},
            format='json',
        )
        self.assertEqual(edited.status_code, status.HTTP_200_OK, edited.data)
        self.assertEqual(edited.data['crop_family'], 'Aizoaceae')
        self.assertEqual(edited.data['crop_family_display_name'], 'IJskruidfamilie')

        imported = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/import/?language=nl',
            {'mode': 'copy'},
            format='json',
        )
        self.assertEqual(imported.status_code, status.HTTP_201_CREATED, imported.data)
        self.assertEqual(imported.data['crop']['crop_family'], 'Aizoaceae')
        self.assertEqual(imported.data['crop']['crop_family_display_name'], 'IJskruidfamilie')
        self.assertIsNone(imported.data['crop']['effective_rotation_break_years'])

    def test_non_admin_cannot_restore_a_different_variety_identity(self):
        public_crop = PublicCrop.objects.create(
            name='Tomato', variety='Roma VF', status='published', created_by=self.user, version=2,
        )
        PublicCropRevision.objects.create(
            public_crop=public_crop,
            version=1,
            action=PublicCropRevision.ACTION_CREATED,
            snapshot={'variety': 'Roma'},
        )
        PublicCropRevision.objects.create(
            public_crop=public_crop,
            version=2,
            action=PublicCropRevision.ACTION_UPDATED,
            snapshot={'variety': 'Roma VF'},
        )

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/revert/',
            {'version': 1, 'base_version': 2},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(response.data['code'], 'public_crop_identity_admin_required')
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.variety, 'Roma VF')
        self.assertEqual(public_crop.version, 2)

    def test_public_crop_edit_and_revert_do_not_mutate_imported_project_crop(self):
        public_crop = PublicCrop.objects.create(
            name='Bean',
            variety='Neckargold',
            status='published',
            created_by=self.user,
            notes='Public v1',
            growth_duration_days=55,
        )
        import_response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')
        imported = Crop.objects.get(id=import_response.data['crop']['id'])

        self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            {'base_version': 1, 'notes': 'Public v2', 'growth_duration_days': 60},
            format='json',
        )
        self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/revert/',
            {'version': 1, 'base_version': 2},
            format='json',
        )

        imported.refresh_from_db()
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.notes, 'Public v1')
        self.assertEqual(imported.notes, 'Public v1')
        self.assertEqual(imported.growth_duration_days, 55)
        self.assertEqual(imported.source_public_crop, public_crop)

    def test_moderator_can_create_change_proposal_for_allowed_fields(self):
        grant_public_library_moderator_access(self.user)
        public_crop = PublicCrop.objects.create(name='Tomato', variety='Roma', status='published', created_by=self.user)

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/change-proposals/',
            {
                'summary': 'Add clearer cultivation notes',
                'proposed_data': {'notes': 'Prefers warm protected conditions.'},
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        proposal = PublicCropChangeProposal.objects.get()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(proposal.proposed_by, self.user)
        self.assertEqual(proposal.proposed_data['notes'], 'Prefers warm protected conditions.')

    def _assert_library_editor_forbidden(self, response):
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN, response.data)
        self.assertEqual(response.data['code'], 'library_editor_moderator_required')

    def test_ordinary_users_cannot_edit_or_propose_directly_whatever_their_trust(self):
        """Only moderators use the library editor; trust level does not matter (#2417)."""
        public_crop = PublicCrop.objects.create(
            name='Tomato', variety='Roma', status='published', created_by=self.user,
            notes='Original', version=1,
        )
        new_user = User.objects.create_user(
            username='new-contributor', password='pw', is_active=True,
        )
        established_user = User.objects.create_user(
            username='trusted-contributor', password='pw', is_active=True,
        )
        grant_established_trust(established_user)

        for user in (new_user, established_user):
            with self.subTest(user=user.username):
                self.client.force_authenticate(user=user)
                self._assert_library_editor_forbidden(self.client.patch(
                    f'/openfarmplanner/api/public-crops/{public_crop.id}/',
                    {'base_version': 1, 'notes': 'Direct edit'},
                    format='json',
                ))
                self._assert_library_editor_forbidden(self.client.post(
                    f'/openfarmplanner/api/public-crops/{public_crop.id}/change-proposals/',
                    {'summary': 'Proposal', 'proposed_data': {'notes': 'Proposal'}},
                    format='json',
                ))

        public_crop.refresh_from_db()
        self.assertEqual(public_crop.notes, 'Original')
        self.assertEqual(public_crop.version, 1)
        self.assertFalse(PublicCropChangeProposal.objects.filter(public_crop=public_crop).exists())

    def test_an_ordinary_users_restore_waits_for_review_even_when_established(self):
        grant_public_library_moderator_access(self.user)
        public_crop = PublicCrop.objects.create(
            name='Tomato', variety='Roma', status='published', created_by=self.user,
            notes='v1', version=1,
        )
        self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            {'base_version': 1, 'notes': 'v2'},
            format='json',
        )
        established_user = User.objects.create_user(
            username='trusted-restorer', password='pw', is_active=True,
        )
        grant_established_trust(established_user)
        self.client.force_authenticate(user=established_user)

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/revert/',
            {'version': 1, 'base_version': 2},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED, response.data)
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.notes, 'v2')
        self.assertEqual(public_crop.version, 2)
        self.assertTrue(PublicCropChangeProposal.objects.filter(
            public_crop=public_crop, proposed_by=established_user,
            status=PublicCropChangeProposal.STATUS_PENDING,
        ).exists())

    def test_removing_the_moderator_role_closes_the_library_editor(self):
        public_crop = PublicCrop.objects.create(
            name='Tomato', variety='Roma', status='published', created_by=self.user,
            notes='v1', version=1,
        )
        grant_public_library_moderator_access(self.user)
        edited = self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            {'base_version': 1, 'notes': 'v2'},
            format='json',
        )
        self.assertEqual(edited.status_code, status.HTTP_200_OK, edited.data)

        self.user.groups.clear()
        self.user = User.objects.get(pk=self.user.pk)
        self.client.force_authenticate(user=self.user)

        self._assert_library_editor_forbidden(self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            {'base_version': 2, 'notes': 'v3'},
            format='json',
        ))
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.notes, 'v2')

    def test_guest_demo_user_cannot_create_change_proposal(self):
        public_crop = PublicCrop.objects.create(name='Lettuce', variety='Bijella', status='published', created_by=self.user)
        demo_session = create_guest_demo_session()
        self.client.force_authenticate(user=demo_session.user)

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/change-proposals/',
            {'summary': 'Demo proposal', 'proposed_data': {'notes': 'Demo edit'}},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(response.data['code'], 'guest_demo_restricted')
        self.assertFalse(PublicCropChangeProposal.objects.filter(public_crop=public_crop).exists())

    def test_change_proposal_rejects_unsupported_fields(self):
        grant_public_library_moderator_access(self.user)
        public_crop = PublicCrop.objects.create(name='Tomato', variety='Roma', status='published', created_by=self.user)

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/change-proposals/',
            {
                'summary': 'Rename entry',
                'proposed_data': {'name': 'Cherry tomato'},
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(PublicCropChangeProposal.objects.count(), 0)

    def test_change_proposal_rejects_invalid_field_values(self):
        grant_public_library_moderator_access(self.user)
        public_crop = PublicCrop.objects.create(
            name='Tomato', variety='Roma', status='published', created_by=self.user,
        )

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/change-proposals/',
            {
                'summary': 'Malformed values',
                'proposed_data': {
                    'growth_duration_days': {'not': 'a number'},
                    'seed_packages': [{'size_value': -1, 'size_unit': 'bucket'}],
                },
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(PublicCropChangeProposal.objects.exists())

    def test_change_proposal_accepts_valid_seed_package_values(self):
        grant_public_library_moderator_access(self.user)
        public_crop = PublicCrop.objects.create(
            name='Tomato', variety='Roma', status='published', created_by=self.user,
        )

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/change-proposals/',
            {
                'summary': 'Add package evidence',
                'proposed_data': {
                    'seed_packages': [{
                        'size_value': 25.0,
                        'size_unit': 'g',
                        'evidence_text': 'Supplier catalogue',
                    }],
                },
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        proposal = PublicCropChangeProposal.objects.get()
        moderator = User.objects.create_user(
            username='seed-package-proposal-moderator', password='testpass', is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        self.client.force_authenticate(user=moderator)

        approval = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/change-proposals/{proposal.id}/approve/',
            reviewed_approval(proposal.id),
            format='json',
        )

        self.assertEqual(approval.status_code, status.HTTP_200_OK)
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.seed_packages[0]['size_value'], 25.0)

    def test_change_proposal_approval_revalidates_legacy_payload(self):
        moderator = User.objects.create_user(
            username='legacy-proposal-moderator', password='testpass', is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        public_crop = PublicCrop.objects.create(
            name='Tomato', variety='Roma', status='published', created_by=self.user,
            growth_duration_days=60,
        )
        proposal = PublicCropChangeProposal.objects.create(
            public_crop=public_crop,
            proposed_by=self.user,
            summary='Legacy malformed proposal',
            proposed_data={'growth_duration_days': {'not': 'a number'}},
        )
        self.client.force_authenticate(user=moderator)

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/change-proposals/{proposal.id}/approve/',
            reviewed_approval(proposal.id),
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        proposal.refresh_from_db()
        public_crop.refresh_from_db()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(public_crop.growth_duration_days, 60)

    def test_only_moderator_can_approve_change_proposal_and_public_crop_version_increments(self):
        moderator = User.objects.create_user(
            username='proposal-moderator',
            email='proposal-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        public_crop = PublicCrop.objects.create(
            name='Tomato',
            variety='Roma',
            status='published',
            created_by=self.user,
            notes='Old notes',
            version=1,
        )
        proposal = PublicCropChangeProposal.objects.create(
            public_crop=public_crop,
            proposed_by=self.user,
            summary='Improve notes',
            proposed_data={'notes': 'Improved notes', 'growth_duration_days': 65},
        )

        forbidden_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/change-proposals/{proposal.id}/approve/',
            {},
            format='json',
        )
        self.client.force_authenticate(user=moderator)
        approved_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/change-proposals/{proposal.id}/approve/',
            reviewed_approval(proposal.id, review_note='Looks plausible.'),
            format='json',
        )

        self.assertEqual(forbidden_response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(approved_response.status_code, status.HTTP_200_OK)
        public_crop.refresh_from_db()
        proposal.refresh_from_db()
        self.assertEqual(public_crop.notes, 'Improved notes')
        self.assertEqual(public_crop.growth_duration_days, 65)
        self.assertEqual(public_crop.version, 2)
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_APPROVED)
        self.assertEqual(proposal.reviewed_by, moderator)

    def _make_moderator(self, username: str):
        moderator = User.objects.create_user(
            username=username,
            email=f'{username}@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        return moderator

    def test_pending_change_proposals_requires_moderator(self):
        response = self.client.get('/openfarmplanner/api/public-crops/pending-change-proposals/')

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_pending_change_proposals_lists_only_pending_across_entries(self):
        moderator = self._make_moderator('queue-moderator')
        first = PublicCrop.objects.create(
            name='Tomato', variety='Roma', status='published', created_by=self.user, version=1,
        )
        second = PublicCrop.objects.create(
            name='Carrot', variety='Nantes', status='published', created_by=self.user, version=1,
        )
        pending_first = PublicCropChangeProposal.objects.create(
            public_crop=first, proposed_by=self.user, summary='First', proposed_data={'notes': 'a'},
        )
        pending_second = PublicCropChangeProposal.objects.create(
            public_crop=second, proposed_by=self.user, summary='Second', proposed_data={'notes': 'b'},
        )
        PublicCropChangeProposal.objects.create(
            public_crop=first,
            proposed_by=self.user,
            summary='Already handled',
            proposed_data={'notes': 'c'},
            status=PublicCropChangeProposal.STATUS_APPROVED,
        )

        self.client.force_authenticate(user=moderator)
        response = self.client.get('/openfarmplanner/api/public-crops/pending-change-proposals/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(
            [item['id'] for item in response.data['results']],
            [pending_first.id, pending_second.id],
        )
        self.assertEqual(response.data['results'][1]['public_crop_label'], 'Carrot (Nantes)')

    def test_pending_change_proposals_includes_drafts_hidden_from_the_library(self):
        """A new-publish proposal points at a draft entry, which the viewset's
        published-only queryset hides — the queue must still list it, or the
        proposal could never be approved."""
        moderator = self._make_moderator('queue-draft-moderator')
        draft = PublicCrop.objects.create(
            name='Rhabarber', variety='Holsteiner', status=PublicCrop.STATUS_DRAFT,
            created_by=self.user, version=1,
        )
        proposal = PublicCropChangeProposal.objects.create(
            public_crop=draft,
            proposed_by=self.user,
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            summary='New publish awaiting moderation',
            proposed_data={},
        )

        self.client.force_authenticate(user=moderator)
        response = self.client.get('/openfarmplanner/api/public-crops/pending-change-proposals/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual([item['id'] for item in response.data['results']], [proposal.id])
        self.assertEqual(response.data['results'][0]['kind'], PublicCropChangeProposal.KIND_NEW_PUBLISH)

    def test_moderator_can_reject_change_proposal_without_changing_public_crop(self):
        moderator = User.objects.create_user(
            username='proposal-reject-moderator',
            email='proposal-reject-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        public_crop = PublicCrop.objects.create(
            name='Tomato',
            variety='Roma',
            status='published',
            created_by=self.user,
            notes='Original notes',
        )
        proposal = PublicCropChangeProposal.objects.create(
            public_crop=public_crop,
            proposed_by=self.user,
            summary='Change notes',
            proposed_data={'notes': 'Rejected notes'},
        )
        self.client.force_authenticate(user=moderator)

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/change-proposals/{proposal.id}/reject/',
            {'review_note': 'Needs sources.'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        public_crop.refresh_from_db()
        proposal.refresh_from_db()
        self.assertEqual(public_crop.notes, 'Original notes')
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_REJECTED)
        self.assertEqual(proposal.review_note, 'Needs sources.')

    def test_new_trust_level_user_edit_creates_proposal_instead_of_live_update(self):
        """A fresh moderator account's direct PATCH is queued for moderation, not applied."""
        new_user = User.objects.create_user(
            username='fresh-account', email='fresh-account@example.com', password='pw', is_active=True,
        )
        grant_public_library_moderator_access(new_user)
        self.client.force_authenticate(user=new_user)
        public_crop = PublicCrop.objects.create(
            name='Tomato', variety='Roma', status='published', created_by=self.user, notes='Original',
        )

        response = self.client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            {'notes': 'Changed by a brand-new account'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED)
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.notes, 'Original')
        proposal = PublicCropChangeProposal.objects.get(public_crop=public_crop)
        self.assertEqual(proposal.kind, PublicCropChangeProposal.KIND_EDIT)
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(proposal.proposed_by, new_user)
        self.assertEqual(proposal.proposed_data['notes'], 'Changed by a brand-new account')
        self.assertFalse(proposal.origin_api)
        self.assertFalse(proposal.origin_declared_agent)

    def test_api_token_edit_always_creates_proposal_regardless_of_trust_level(self):
        """A ProjectApiToken write always queues, even for the token owner's own established account."""
        grant_public_library_moderator_access(self.user)
        from farm.models import ProjectApiToken

        grant_established_trust(self.user)
        token, raw_token = ProjectApiToken.create_token(
            user=self.user, project=self.project, name='Agent token', scope=ProjectApiToken.SCOPE_WRITE,
        )
        public_crop = PublicCrop.objects.create(
            name='Tomato', variety='Roma', status='published', created_by=self.user, notes='Original',
        )
        token_client = APIClient()
        token_client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw_token}', HTTP_X_CLIENT_DECLARED_TYPE='agent')

        response = token_client.patch(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            {'notes': 'Changed via API token'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED)
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.notes, 'Original')
        proposal = PublicCropChangeProposal.objects.get(public_crop=public_crop)
        self.assertTrue(proposal.origin_api)
        self.assertTrue(proposal.origin_declared_agent)

    def _publish_as_new_trust_level_user(self):
        """A fresh account with its own project/crop/species, ready to publish."""
        new_user = User.objects.create_user(
            username='fresh-publisher', email='fresh-publisher@example.com', password='pw', is_active=True,
        )
        project = Project.objects.create(name='Fresh Project', slug='fresh-project')
        ProjectMembership.objects.create(user=new_user, project=project, role='admin')
        species = CropSpecies.objects.create(name='Carrot')
        crop = Crop.objects.create(
            name='Carrot', variety='Nantaise', crop_species=species,
            growth_duration_days=70, harvest_duration_days=20, project=project,
        )
        client = APIClient()
        client.force_authenticate(user=new_user)
        client.defaults['HTTP_X_PROJECT_ID'] = str(project.id)
        response = client.post(
            f'/openfarmplanner/api/crops/{crop.id}/publish-public/',
            {'accepted_public_library_terms': True, 'crop_species_id': species.id, 'original_language_code': 'en'},
            format='json',
        )
        return new_user, crop, response

    def test_new_trust_level_user_publish_creates_draft_and_proposal(self):
        new_user, crop, response = self._publish_as_new_trust_level_user()

        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED)
        self.assertEqual(response.data['operation'], 'pending_moderation')
        draft = PublicCrop.objects.get(name='Carrot', variety='Nantaise')
        self.assertEqual(draft.status, PublicCrop.STATUS_DRAFT)
        proposal = PublicCropChangeProposal.objects.get(public_crop=draft)
        self.assertEqual(proposal.kind, PublicCropChangeProposal.KIND_NEW_PUBLISH)
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(proposal.proposed_by, new_user)
        # A draft is invisible on the published-only list/detail surface.
        list_response = self.client.get('/openfarmplanner/api/public-crops/')
        self.assertNotIn(draft.id, [row['id'] for row in list_response.data['results']])
        detail_response = self.client.get(f'/openfarmplanner/api/public-crops/{draft.id}/')
        self.assertEqual(detail_response.status_code, status.HTTP_404_NOT_FOUND)
        crop.refresh_from_db()
        self.assertIsNone(crop.source_public_crop)

    def test_republish_by_new_trust_level_owner_queues_instead_of_overwriting_live_entry(self):
        """Owning the published entry must not be a way around the queue.

        `find_owned_public_crop_for_update` matched before the moderation gate
        was consulted, so an untrusted contributor (or any API token) that had
        already published an entry could overwrite the live library row.
        """
        new_user, crop, first_response = self._publish_as_new_trust_level_user()
        self.assertEqual(first_response.status_code, status.HTTP_202_ACCEPTED)
        draft = PublicCrop.objects.get(name='Carrot', variety='Nantaise')
        # Approve it, so the contributor now owns a *published* entry.
        moderator = self._make_moderator('republish-moderator')
        self.client.force_authenticate(user=moderator)
        proposal = PublicCropChangeProposal.objects.get(public_crop=draft)
        approve = self.client.post(
            f'/openfarmplanner/api/public-crops/{draft.id}/change-proposals/{proposal.id}/approve/',
            reviewed_approval(proposal.id), format='json',
        )
        self.assertEqual(approve.status_code, status.HTTP_200_OK)
        draft.refresh_from_db()
        self.assertEqual(draft.status, PublicCrop.STATUS_PUBLISHED)
        published_notes = draft.notes
        published_version = draft.version

        # Same account, still at the "new" trust level, publishes again with
        # changed values.
        crop.notes = 'Injected content on the live entry'
        crop.growth_duration_days = 999
        crop.save(update_fields=['notes', 'growth_duration_pre_cultivation_days'])
        client = APIClient()
        client.force_authenticate(user=new_user)
        client.defaults['HTTP_X_PROJECT_ID'] = str(crop.project_id)
        response = client.post(
            f'/openfarmplanner/api/crops/{crop.id}/publish-public/',
            {'accepted_public_library_terms': True, 'original_language_code': 'en'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED)
        self.assertEqual(response.data['operation'], 'pending_moderation')
        self.assertEqual(response.data['change_proposal']['kind'], PublicCropChangeProposal.KIND_EDIT)
        draft.refresh_from_db()
        self.assertEqual(draft.notes, published_notes)
        self.assertEqual(draft.version, published_version)
        self.assertNotEqual(draft.growth_duration_days, 999)
        queued = PublicCropChangeProposal.objects.get(
            public_crop=draft, status=PublicCropChangeProposal.STATUS_PENDING,
        )
        self.assertEqual(queued.proposed_data['growth_duration_pre_cultivation_days'], 999)

        # The queued payload must survive the approval path's re-validation,
        # or the contributor's update would be unapprovable rather than merely
        # deferred.
        self.client.force_authenticate(user=moderator)
        approve_edit = self.client.post(
            f'/openfarmplanner/api/public-crops/{draft.id}/change-proposals/{queued.id}/approve/',
            reviewed_approval(queued.id), format='json',
        )
        self.assertEqual(approve_edit.status_code, status.HTTP_200_OK, approve_edit.data)
        draft.refresh_from_db()
        self.assertEqual(draft.growth_duration_days, 999)
        self.assertEqual(draft.notes, 'Injected content on the live entry')

    def test_queued_variety_publish_does_not_publish_a_live_species_entry(self):
        """`ensure_general_public_crop` created a *published* species-level
        entry from the untrusted crop's own values, while the variety it came
        with was only queued as a draft."""
        _new_user, _crop, response = self._publish_as_new_trust_level_user()

        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED)
        self.assertFalse(
            PublicCrop.objects.filter(
                name='Carrot', variety='', status=PublicCrop.STATUS_PUBLISHED,
            ).exists(),
            'a queued variety publish must not put a species-level entry live',
        )

    def test_approving_a_queued_variety_publish_creates_the_species_entry(self):
        """The species-level entry a variety hangs off is deferred to approval,
        not dropped."""
        _new_user, _crop, response = self._publish_as_new_trust_level_user()
        draft = PublicCrop.objects.get(name='Carrot', variety='Nantaise')
        proposal = PublicCropChangeProposal.objects.get(public_crop=draft)
        moderator = self._make_moderator('species-entry-moderator')
        self.client.force_authenticate(user=moderator)

        approve = self.client.post(
            f'/openfarmplanner/api/public-crops/{draft.id}/change-proposals/{proposal.id}/approve/',
            reviewed_approval(proposal.id), format='json',
        )

        self.assertEqual(approve.status_code, status.HTTP_200_OK)
        self.assertTrue(
            PublicCrop.objects.filter(
                name='Carrot', variety='', status=PublicCrop.STATUS_PUBLISHED,
            ).exists(),
        )

    @override_settings(PUBLIC_CROP_MAX_PENDING_PROPOSALS_PER_USER=1)
    def test_edit_proposal_is_rejected_once_pending_queue_limit_is_reached(self):
        """A flood of edits from one account stops once its backlog hits the cap."""
        new_user = User.objects.create_user(
            username='flooder', email='flooder@example.com', password='pw', is_active=True,
        )
        grant_public_library_moderator_access(new_user)
        self.client.force_authenticate(user=new_user)
        first_crop = PublicCrop.objects.create(
            name='Tomato', variety='Roma', status='published', created_by=self.user,
        )
        second_crop = PublicCrop.objects.create(
            name='Potato', variety='Charlotte', status='published', created_by=self.user,
        )

        first = self.client.patch(
            f'/openfarmplanner/api/public-crops/{first_crop.id}/',
            {'notes': 'First'}, format='json',
        )
        self.assertEqual(first.status_code, status.HTTP_202_ACCEPTED)

        second = self.client.patch(
            f'/openfarmplanner/api/public-crops/{second_crop.id}/',
            {'notes': 'Second'}, format='json',
        )
        self.assertEqual(second.status_code, status.HTTP_429_TOO_MANY_REQUESTS)
        self.assertEqual(second.data['code'], 'pending_proposal_limit_exceeded')
        self.assertEqual(PublicCropChangeProposal.objects.filter(proposed_by=new_user).count(), 1)

    @override_settings(PUBLIC_CROP_MAX_PENDING_PROPOSALS_PER_USER=1)
    def test_new_publish_is_rejected_once_pending_queue_limit_is_reached(self):
        """The same cap applies to brand-new-publish proposals, not only edits."""
        new_user = User.objects.create_user(
            username='flood-publisher', email='flood-publisher@example.com',
            password='pw', is_active=True,
        )
        project = Project.objects.create(name='Flood Project', slug='flood-project')
        ProjectMembership.objects.create(user=new_user, project=project, role='admin')
        # An existing pending proposal for this user already fills the cap.
        PublicCropChangeProposal.objects.create(
            public_crop=PublicCrop.objects.create(
                name='Existing draft', status=PublicCrop.STATUS_DRAFT, created_by=new_user,
            ),
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            summary='Already pending',
            proposed_data={},
            proposed_by=new_user,
        )
        crop = Crop.objects.create(
            name='Carrot', variety='Nantaise',
            growth_duration_days=70, harvest_duration_days=20, project=project,
        )
        client = APIClient()
        client.force_authenticate(user=new_user)
        client.defaults['HTTP_X_PROJECT_ID'] = str(project.id)

        response = client.post(
            f'/openfarmplanner/api/crops/{crop.id}/publish-public/',
            {'accepted_public_library_terms': True, 'original_language_code': 'en'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_429_TOO_MANY_REQUESTS, response.data)
        self.assertEqual(response.data['code'], 'pending_proposal_limit_exceeded')
        self.assertFalse(PublicCrop.objects.filter(name='Carrot', variety='Nantaise').exists())

    def test_approving_new_publish_proposal_publishes_and_links_project_crop(self):
        new_user, crop, response = self._publish_as_new_trust_level_user()
        draft = PublicCrop.objects.get(name='Carrot', variety='Nantaise')
        proposal = PublicCropChangeProposal.objects.get(public_crop=draft)
        moderator = User.objects.create_user(
            username='publish-moderator', email='publish-moderator@example.com', password='pw', is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        self.client.force_authenticate(user=moderator)

        approve_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{draft.id}/change-proposals/{proposal.id}/approve/',
            reviewed_approval(proposal.id), format='json',
        )

        self.assertEqual(approve_response.status_code, status.HTTP_200_OK)
        draft.refresh_from_db()
        proposal.refresh_from_db()
        crop.refresh_from_db()
        self.assertEqual(draft.status, PublicCrop.STATUS_PUBLISHED)
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_APPROVED)
        self.assertEqual(crop.source_public_crop, draft)
        list_response = self.client.get('/openfarmplanner/api/public-crops/')
        self.assertIn(draft.id, [row['id'] for row in list_response.data['results']])

    def test_rejecting_new_publish_proposal_removes_the_draft_non_destructively(self):
        _new_user, _crop, _response = self._publish_as_new_trust_level_user()
        draft = PublicCrop.objects.get(name='Carrot', variety='Nantaise')
        proposal = PublicCropChangeProposal.objects.get(public_crop=draft)
        moderator = User.objects.create_user(
            username='reject-publish-moderator', email='reject-publish-moderator@example.com', password='pw', is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        self.client.force_authenticate(user=moderator)

        reject_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{draft.id}/change-proposals/{proposal.id}/reject/',
            {'review_note': 'Not ready yet.'}, format='json',
        )

        self.assertEqual(reject_response.status_code, status.HTTP_200_OK)
        draft.refresh_from_db()
        proposal.refresh_from_db()
        self.assertEqual(draft.status, PublicCrop.STATUS_REMOVED)
        self.assertEqual(draft.removal_reason, PublicCrop.REMOVAL_REASON_PROPOSAL_REJECTED)
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_REJECTED)
        # The proposal row survives the rejection (it did not cascade-delete).
        self.assertTrue(PublicCropChangeProposal.objects.filter(pk=proposal.pk).exists())

    def test_import_requires_project_membership_header(self):
        public_crop = PublicCrop.objects.create(name='Kale', variety='Nero', status='published', created_by=self.user)
        del self.client.defaults['HTTP_X_PROJECT_ID']

        response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_contributor_can_remove_own_public_crop_without_changing_imported_project_copy(self):
        public_crop = PublicCrop.objects.create(
            name='Bean',
            variety='Canadian Wonder',
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.user,
            growth_duration_days=70,
            harvest_duration_days=30,
        )
        import_response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/import/', {}, format='json')
        imported = Crop.objects.get(id=import_response.data['crop']['id'])

        response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/remove/', {}, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        public_crop.refresh_from_db()
        imported.refresh_from_db()
        self.assertEqual(public_crop.status, PublicCrop.STATUS_WITHDRAWN)
        self.assertEqual(imported.name, 'Bean')
        self.assertEqual(imported.source_public_crop, public_crop)
        self.assertTrue(PublicCropStatusEvent.objects.filter(
            public_crop=public_crop,
            from_status=PublicCrop.STATUS_PUBLISHED,
            to_status=PublicCrop.STATUS_WITHDRAWN,
            created_by=self.user,
        ).exists())

        list_response = self.client.get('/openfarmplanner/api/public-crops/')
        self.assertEqual(list_response.status_code, status.HTTP_200_OK)
        self.assertEqual(list_response.data['results'], [])

    def test_non_contributor_without_moderation_rights_cannot_remove_public_crop(self):
        other_user = User.objects.create_user(
            username='other-contributor',
            email='other-contributor@example.com',
            password='testpass',
            is_active=True,
        )
        public_crop = PublicCrop.objects.create(
            name='Bean',
            variety='Canadian Wonder',
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=other_user,
        )

        response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/remove/', {}, format='json')

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.status, PublicCrop.STATUS_PUBLISHED)

    def test_contributor_can_republish_a_crop_removed_from_the_library(self):
        public_crop = PublicCrop.objects.create(
            name='Lettuce',
            variety='Bijella',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species,
            original_language_code='en',
            created_by=self.user,
            source_project=self.project,
            source_project_crop=self.crop,
        )
        remove_response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/remove/', {}, format='json')
        self.assertEqual(remove_response.status_code, status.HTTP_200_OK)

        response = self.publish_current_crop()

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['operation'], 'updated')
        self.assertEqual(response.data['public_crop']['id'], public_crop.id)
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.status, PublicCrop.STATUS_PUBLISHED)
        self.assertEqual(public_crop.version, 2)

    @override_settings(CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED=True)
    def test_withdrawing_entry_closes_pending_proposals_and_notifies_other_proposers_once(self):
        import json

        from accounts.models import UserProjectSettings
        from farm.models import ProjectApiToken, PublicCropChangeProposalMessage
        from farm.services.public_crop_proposal_dedupe import (
            submit_edit_proposal,
            submit_restore_proposal,
        )
        from notifications.models import Notification

        moderator = User.objects.create_user(
            username='withdraw-queue-mod',
            email='withdraw-queue-mod@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        other_user = User.objects.create_user(
            username='other-proposer',
            email='other-proposer@example.com',
            password='testpass',
            is_active=True,
        )
        UserProjectSettings.objects.update_or_create(
            user=other_user, defaults={'ui_language': 'en'},
        )
        multi_user = User.objects.create_user(
            username='multi-proposer',
            email='multi-proposer@example.com',
            password='testpass',
            is_active=True,
        )

        # Contributor publishes a variety under trust mode: live entry + pending edit proposal.
        other_project = Project.objects.create(name='Other Farm', slug='other-farm-2598')
        ProjectMembership.objects.create(
            project=other_project, user=other_user, role=ProjectMembership.ROLE_ADMIN,
        )
        self.crop.growth_duration_days = 65
        self.crop.harvest_duration_days = 20
        self.crop.save()
        public_crop = PublicCrop.objects.create(
            name='Lettuce',
            variety='Bijella',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species,
            original_language_code='en',
            created_by=self.user,
            source_project=self.project,
            source_project_crop=self.crop,
            growth_duration_days=65,
            version=2,
        )
        other_crop = Crop.objects.create(
            project=other_project,
            name='Lettuce',
            variety='Bijella',
            crop_species=self.species,
            growth_duration_days=88,
            source_public_crop=public_crop,
            source_public_version=2,
        )
        own_live = PublicCropChangeProposal.objects.create(
            public_crop=public_crop,
            proposed_by=self.user,
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            status=PublicCropChangeProposal.STATUS_LIVE,
            summary='Published directly: Lettuce (Bijella)',
        )
        own_pending = submit_edit_proposal(
            public_crop=public_crop,
            user=self.user,
            data={'notes': 'Own pending note'},
            summary='Own pending edit',
        ).proposal
        other_pending = submit_edit_proposal(
            public_crop=public_crop,
            user=other_user,
            data={'growth_duration_days': 88},
            summary='Other user pending edit',
            source_project=other_project,
            source_crop=other_crop,
        ).proposal
        multi_edit = submit_edit_proposal(
            public_crop=public_crop,
            user=multi_user,
            data={'notes': 'Multi edit'},
            summary='Multi user edit',
        ).proposal
        multi_restore = submit_restore_proposal(
            public_crop=public_crop,
            user=multi_user,
            changes={'growth_duration_days': 60},
            restore_version=1,
            restore_base_version=2,
        ).proposal
        prior_approved = PublicCropChangeProposal.objects.create(
            public_crop=public_crop,
            proposed_by=other_user,
            kind=PublicCropChangeProposal.KIND_EDIT,
            status=PublicCropChangeProposal.STATUS_APPROVED,
            summary='Already approved edit',
            proposed_data={'notes': 'Earlier approved'},
        )
        # Attach a waiting contributor reply to verify it leaves "New replies".
        PublicCropChangeProposalMessage.objects.create(
            proposal=other_pending,
            author=moderator,
            author_role=PublicCropChangeProposalMessage.ROLE_MODERATOR,
            body='Which source?',
        )
        PublicCropChangeProposalMessage.objects.create(
            proposal=other_pending,
            author=other_user,
            author_role=PublicCropChangeProposalMessage.ROLE_CONTRIBUTOR,
            body='Trial log 2026',
        )
        Notification.objects.filter(recipient__in=[self.user, other_user, multi_user]).delete()

        # Contributor withdraws the published entry.
        self.client.force_authenticate(user=self.user)
        remove_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/remove/', {}, format='json',
        )
        self.assertEqual(remove_response.status_code, status.HTTP_200_OK)

        public_crop.refresh_from_db()
        self.assertEqual(public_crop.status, PublicCrop.STATUS_WITHDRAWN)

        # Own pending proposal becomes withdrawn; contributor receives NO notification.
        own_pending.refresh_from_db()
        self.assertEqual(own_pending.status, PublicCropChangeProposal.STATUS_WITHDRAWN)
        self.assertIsNotNone(own_pending.withdrawn_at)
        self.assertIsNone(own_pending.active_dedupe_key)
        self.assertEqual(Notification.objects.filter(recipient=self.user).count(), 0)

        # Other users' pending proposals become closed; each receives EXACTLY ONE notification.
        for proposal in (other_pending, multi_edit, multi_restore):
            proposal.refresh_from_db()
            self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_CLOSED)
            self.assertIsNone(proposal.withdrawn_at)
            self.assertIsNone(proposal.active_dedupe_key)

        other_notifs = list(Notification.objects.filter(recipient=other_user))
        self.assertEqual(len(other_notifs), 1)
        self.assertEqual(
            other_notifs[0].notification_type,
            Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_CLOSED,
        )
        self.assertEqual(other_notifs[0].target_type, Notification.TARGET_CONTRIBUTION)
        self.assertEqual(other_notifs[0].target_id, other_pending.pk)
        self.assertEqual(other_notifs[0].context['proposal'], str(other_pending.pk))
        self.assertIn('was closed because the entry was withdrawn', other_notifs[0].message)
        self.assertNotIn('rejected', other_notifs[0].message.lower())

        # User with both a pending edit and restore proposal still gets exactly ONE notification.
        self.assertEqual(Notification.objects.filter(recipient=multi_user).count(), 1)

        # Non-pending proposals stay untouched, and project crop values stay unchanged.
        own_live.refresh_from_db()
        prior_approved.refresh_from_db()
        self.crop.refresh_from_db()
        other_crop.refresh_from_db()
        self.assertEqual(own_live.status, PublicCropChangeProposal.STATUS_LIVE)
        self.assertEqual(prior_approved.status, PublicCropChangeProposal.STATUS_APPROVED)
        self.assertEqual(self.crop.growth_duration_days, 65)
        self.assertEqual(other_crop.growth_duration_days, 88)

        # Moderation queue, count, new_replies, moderation-queue API, and MCP tool are empty.
        mod_client = APIClient()
        mod_client.force_authenticate(user=moderator)
        pending_resp = mod_client.get('/openfarmplanner/api/public-crops/pending-change-proposals/')
        self.assertEqual(pending_resp.status_code, status.HTTP_200_OK)
        self.assertEqual(pending_resp.data['count'], 0)
        replies_resp = mod_client.get(
            '/openfarmplanner/api/public-crops/pending-change-proposals/?status=new_replies',
        )
        self.assertEqual(replies_resp.status_code, status.HTTP_200_OK)
        self.assertEqual(replies_resp.data['count'], 0)
        queue_resp = mod_client.get('/openfarmplanner/api/public-crops/moderation-queue/')
        self.assertEqual(queue_resp.status_code, status.HTTP_200_OK)
        self.assertEqual(queue_resp.data['count'], 0)

        mod_project = Project.objects.create(name='Mod Farm', slug='mod-farm-2598')
        ProjectMembership.objects.create(
            project=mod_project, user=moderator, role=ProjectMembership.ROLE_ADMIN,
        )
        _token_obj, raw_token = ProjectApiToken.create_token(
            project=mod_project,
            user=moderator,
            name='Mod Queue MCP',
            scope=ProjectApiToken.SCOPE_READ,
            library_moderation_read=True,
        )
        mcp_client = APIClient()
        mcp_client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw_token}')
        mcp_resp = mcp_client.post(
            '/openfarmplanner/api/mcp/',
            {
                'jsonrpc': '2.0',
                'id': 1,
                'method': 'tools/call',
                'params': {'name': 'list_moderation_queue', 'arguments': {}},
            },
            format='json',
        )
        self.assertEqual(mcp_resp.status_code, status.HTTP_200_OK)
        mcp_payload = json.loads(mcp_resp.data['result']['content'][0]['text'])
        self.assertEqual(mcp_payload['count'], 0)

        # "My contributions" shows withdrawn for contributor, closed for other user.
        own_contrib = self.client.get('/openfarmplanner/api/public-crops/my-contributions/')
        self.assertEqual(own_contrib.data['status_counts']['withdrawn'], 1)
        self.assertEqual(own_contrib.data['status_counts']['pending'], 0)

        other_client = APIClient()
        other_client.force_authenticate(user=other_user)
        other_contrib = other_client.get(
            '/openfarmplanner/api/public-crops/my-contributions/?status=closed',
        )
        self.assertEqual(other_contrib.status_code, status.HTTP_200_OK)
        self.assertEqual(other_contrib.data['status_counts']['closed'], 1)
        self.assertEqual(other_contrib.data['status_counts']['pending'], 0)
        self.assertEqual(
            [item['id'] for item in other_contrib.data['results']], [other_pending.pk],
        )

        # Moderator summary notification reflects zero pending items.
        summary_notif = Notification.objects.filter(
            recipient=moderator,
            notification_type=Notification.TYPE_CROP_LIBRARY_MODERATION_SUMMARY,
        ).first()
        if summary_notif is not None:
            self.assertEqual(summary_notif.context['pending'], 0)

    def test_republishing_withdrawn_entry_keeps_closed_proposals_closed_and_allows_new_proposals(
        self,
    ):
        from farm.services.public_crop_proposal_dedupe import OUTCOME_CREATED, submit_edit_proposal

        other_user = User.objects.create_user(
            username='republish-proposer',
            email='republish-proposer@example.com',
            password='testpass',
            is_active=True,
        )
        public_crop = PublicCrop.objects.create(
            name='Lettuce',
            variety='Bijella',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species,
            original_language_code='en',
            created_by=self.user,
            source_project=self.project,
            source_project_crop=self.crop,
            growth_duration_days=65,
        )
        own_old = submit_edit_proposal(
            public_crop=public_crop,
            user=self.user,
            data={'notes': 'Old own proposal'},
            summary='Old own edit',
        ).proposal
        other_old = submit_edit_proposal(
            public_crop=public_crop,
            user=other_user,
            data={'notes': 'Old other proposal'},
            summary='Old other edit',
        ).proposal

        self.assertEqual(
            self.client.post(
                f'/openfarmplanner/api/public-crops/{public_crop.id}/remove/', {}, format='json',
            ).status_code,
            status.HTTP_200_OK,
        )
        republish_resp = self.publish_current_crop()
        self.assertEqual(republish_resp.status_code, status.HTTP_200_OK)
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.status, PublicCrop.STATUS_PUBLISHED)

        # Old proposals stay withdrawn/closed after republish.
        own_old.refresh_from_db()
        other_old.refresh_from_db()
        self.assertEqual(own_old.status, PublicCropChangeProposal.STATUS_WITHDRAWN)
        self.assertEqual(other_old.status, PublicCropChangeProposal.STATUS_CLOSED)

        # New proposals can be submitted cleanly by both users.
        new_other = submit_edit_proposal(
            public_crop=public_crop,
            user=other_user,
            data={'notes': 'Fresh proposal after republish'},
            summary='New other edit',
        )
        new_own = submit_edit_proposal(
            public_crop=public_crop,
            user=self.user,
            data={'notes': 'Fresh own proposal after republish'},
            summary='New own edit',
        )
        self.assertEqual(new_other.outcome, OUTCOME_CREATED)
        self.assertEqual(new_own.outcome, OUTCOME_CREATED)
        self.assertNotEqual(new_other.proposal.pk, other_old.pk)
        self.assertNotEqual(new_own.proposal.pk, own_old.pk)
        self.assertEqual(new_other.proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(new_own.proposal.status, PublicCropChangeProposal.STATUS_PENDING)

    def test_rejection_undo_is_blocked_after_contributor_withdraws_entry(self):
        from farm.services.public_crop_proposal_dedupe import submit_edit_proposal

        moderator = User.objects.create_user(
            username='undo-after-withdraw-mod',
            email='undo-after-withdraw-mod@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        other_user = User.objects.create_user(
            username='undo-after-withdraw-proposer',
            email='undo-after-withdraw-proposer@example.com',
            password='testpass',
            is_active=True,
        )
        public_crop = PublicCrop.objects.create(
            name='Lettuce',
            variety='Bijella',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species,
            original_language_code='en',
            created_by=self.user,
            growth_duration_days=65,
        )
        proposal = submit_edit_proposal(
            public_crop=public_crop,
            user=other_user,
            data={'notes': 'To be rejected then entry withdrawn'},
            summary='Edit before withdraw',
        ).proposal

        mod_client = APIClient()
        mod_client.force_authenticate(user=moderator)
        reject_resp = mod_client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/change-proposals/{proposal.pk}/reject/',
            {'review_note': 'Not verified'},
            format='json',
        )
        self.assertEqual(reject_resp.status_code, status.HTTP_200_OK)
        undo_token = reject_resp.data['rejection_undo']['token']

        self.assertEqual(
            self.client.post(
                f'/openfarmplanner/api/public-crops/{public_crop.id}/remove/', {}, format='json',
            ).status_code,
            status.HTTP_200_OK,
        )
        undo_resp = mod_client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/change-proposals/{proposal.pk}/undo-reject/',
            {'undo_token': undo_token},
            format='json',
        )
        self.assertEqual(undo_resp.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(undo_resp.data['code'], 'rejection_undo_conflict')
        proposal.refresh_from_db()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_REJECTED)

    def test_admin_can_remove_public_crop_with_reason(self):
        moderator = User.objects.create_user(
            username='moderator',
            email='moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        self.client.force_authenticate(user=moderator)
        public_crop = PublicCrop.objects.create(
            name='Tomato',
            variety='Roma',
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.user,
        )

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/remove/',
            {'reason': PublicCrop.REMOVAL_REASON_DUPLICATE},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.status, PublicCrop.STATUS_REMOVED)
        self.assertEqual(public_crop.removal_reason, PublicCrop.REMOVAL_REASON_DUPLICATE)
        self.assertTrue(PublicCropStatusEvent.objects.filter(
            public_crop=public_crop,
            to_status=PublicCrop.STATUS_REMOVED,
            reason=PublicCrop.REMOVAL_REASON_DUPLICATE,
            created_by=moderator,
        ).exists())

    def test_public_crop_serializer_exposes_is_contributor_only_for_author(self):
        moderator = User.objects.create_user(
            username='contrib-flag-mod',
            email='contrib-flag-mod@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        public_crop = PublicCrop.objects.create(
            name='Buckwheat',
            variety='BIO',
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.user,
        )

        author_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/')
        self.assertEqual(author_response.status_code, status.HTTP_200_OK)
        self.assertTrue(author_response.data['is_contributor'])

        self.client.force_authenticate(user=moderator)
        mod_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/')
        self.assertEqual(mod_response.status_code, status.HTTP_200_OK)
        self.assertFalse(mod_response.data['is_contributor'])

    def test_retrieve_withdrawn_entry_returns_context_only_for_contributor_or_moderator(self):
        other_user = User.objects.create_user(
            username='unrelated-reader',
            email='unrelated-reader@example.com',
            password='testpass',
            is_active=True,
        )
        moderator = User.objects.create_user(
            username='withdrawn-reader-mod',
            email='withdrawn-reader-mod@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        other_project = Project.objects.create(name='Other Farm', slug='other-farm-2463')
        ProjectMembership.objects.create(
            project=other_project,
            user=self.user,
            role=ProjectMembership.ROLE_ADMIN,
        )

        public_crop = PublicCrop.objects.create(
            name='Buckwheat',
            variety='BIO',
            status=PublicCrop.STATUS_WITHDRAWN,
            created_by=self.user,
            source_project=self.project,
            source_project_crop=self.crop,
        )
        Crop.objects.filter(pk=self.crop.pk).update(source_public_crop=public_crop)

        # Contributor with active project matching the source crop gets republish crop link.
        contrib_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/')
        self.assertEqual(contrib_response.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(contrib_response.data['code'], 'public_crop_withdrawn')
        self.assertEqual(contrib_response.data['entry_status'], PublicCrop.STATUS_WITHDRAWN)
        self.assertEqual(contrib_response.data['public_crop_id'], public_crop.id)
        self.assertEqual(contrib_response.data['source_crop_id'], self.crop.id)
        self.assertFalse(contrib_response.data['can_restore'])

        # Switching to another project hides the crop id from the first project.
        other_project_response = self.client.get(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/',
            HTTP_X_PROJECT_ID=str(other_project.id),
        )
        self.assertEqual(other_project_response.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(other_project_response.data['code'], 'public_crop_withdrawn')
        self.assertIsNone(other_project_response.data['source_crop_id'])

        # Moderator (not the contributor) can restore, without receiving private crop ids.
        self.client.force_authenticate(user=moderator)
        mod_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/')
        self.assertEqual(mod_response.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(mod_response.data['code'], 'public_crop_withdrawn')
        self.assertEqual(mod_response.data['entry_status'], PublicCrop.STATUS_WITHDRAWN)
        self.assertTrue(mod_response.data['can_restore'])
        self.assertIsNone(mod_response.data['source_crop_id'])

        # Unrelated users receive a plain 404 with no unpublished metadata.
        self.client.force_authenticate(user=other_user)
        other_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/')
        self.assertEqual(other_response.status_code, status.HTTP_404_NOT_FOUND)
        self.assertNotIn('code', other_response.data)
        self.assertNotIn('entry_status', other_response.data)

    def test_retrieve_removed_and_draft_entries_respect_visibility(self):
        other_user = User.objects.create_user(
            username='removed-unrelated-reader',
            email='removed-unrelated-reader@example.com',
            password='testpass',
            is_active=True,
        )
        moderator = User.objects.create_user(
            username='removed-reader-mod',
            email='removed-reader-mod@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)

        removed = PublicCrop.objects.create(
            name='Tomato',
            variety='Removed Variety',
            status=PublicCrop.STATUS_REMOVED,
            removal_reason=PublicCrop.REMOVAL_REASON_DUPLICATE,
            created_by=self.user,
            source_project=self.project,
            source_project_crop=self.crop,
        )
        draft = PublicCrop.objects.create(
            name='Tomato',
            variety='Draft Variety',
            status=PublicCrop.STATUS_DRAFT,
            created_by=self.user,
        )

        # Contributor sees removed status, but cannot self-republish or restore.
        contrib_removed = self.client.get(f'/openfarmplanner/api/public-crops/{removed.id}/')
        self.assertEqual(contrib_removed.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(contrib_removed.data['code'], 'public_crop_removed')
        self.assertEqual(contrib_removed.data['entry_status'], PublicCrop.STATUS_REMOVED)
        self.assertFalse(contrib_removed.data['can_restore'])
        self.assertIsNone(contrib_removed.data['source_crop_id'])

        # Drafts never expose structured unavailable metadata.
        contrib_draft = self.client.get(f'/openfarmplanner/api/public-crops/{draft.id}/')
        self.assertEqual(contrib_draft.status_code, status.HTTP_404_NOT_FOUND)
        self.assertNotIn('code', contrib_draft.data)

        # Moderator sees removed status with restore capability, and plain 404 for draft.
        self.client.force_authenticate(user=moderator)
        mod_removed = self.client.get(f'/openfarmplanner/api/public-crops/{removed.id}/')
        self.assertEqual(mod_removed.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(mod_removed.data['code'], 'public_crop_removed')
        self.assertTrue(mod_removed.data['can_restore'])
        mod_draft = self.client.get(f'/openfarmplanner/api/public-crops/{draft.id}/')
        self.assertEqual(mod_draft.status_code, status.HTTP_404_NOT_FOUND)
        self.assertNotIn('code', mod_draft.data)

        # Unrelated user receives a plain 404.
        self.client.force_authenticate(user=other_user)
        other_removed = self.client.get(f'/openfarmplanner/api/public-crops/{removed.id}/')
        self.assertEqual(other_removed.status_code, status.HTTP_404_NOT_FOUND)
        self.assertNotIn('code', other_removed.data)

    def test_moderator_can_restore_a_removed_public_crop(self):
        moderator = User.objects.create_user(
            username='restore-moderator',
            email='restore-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        public_crop = PublicCrop.objects.create(
            name='Tomato',
            variety='Roma',
            status=PublicCrop.STATUS_REMOVED,
            removal_reason=PublicCrop.REMOVAL_REASON_DUPLICATE,
            created_by=self.user,
        )
        self.client.force_authenticate(user=moderator)

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/restore/',
            {},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.status, PublicCrop.STATUS_PUBLISHED)
        self.assertEqual(public_crop.removal_reason, '')
        self.assertTrue(PublicCropStatusEvent.objects.filter(
            public_crop=public_crop,
            from_status=PublicCrop.STATUS_REMOVED,
            to_status=PublicCrop.STATUS_PUBLISHED,
            created_by=moderator,
        ).exists())

    def test_moderator_cannot_restore_removed_public_crop_while_species_is_rejected(self) -> None:
        moderator = User.objects.create_user(
            username='rejected-restore-moderator',
            email='rejected-restore-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        species = CropSpecies.objects.create(
            name='Rejected Restore Species',
            status=CropSpecies.STATUS_PROPOSED,
            proposed_by=self.user,
        )
        public_crop = PublicCrop.objects.create(
            name=species.name,
            variety='Early',
            crop_species=species,
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.user,
        )
        self.client.force_authenticate(user=moderator)

        reject_response = self.client.post(
            f'/openfarmplanner/api/crop-species/{species.id}/reject/',
            {'review_note': 'Not a distinct species'},
            format='json',
        )
        self.assertEqual(reject_response.status_code, status.HTTP_200_OK)
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.status, PublicCrop.STATUS_REMOVED)
        self.assertEqual(public_crop.removal_reason, PublicCrop.REMOVAL_REASON_SPECIES_REJECTED)

        restore_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/restore/',
            {},
            format='json',
        )

        self.assertEqual(
            restore_response.status_code, status.HTTP_400_BAD_REQUEST, restore_response.data,
        )
        self.assertEqual(restore_response.data['code'], 'crop_species_rejected')
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.status, PublicCrop.STATUS_REMOVED)
        self.assertEqual(public_crop.removal_reason, PublicCrop.REMOVAL_REASON_SPECIES_REJECTED)
        self.assertFalse(PublicCropStatusEvent.objects.filter(
            public_crop=public_crop,
            from_status=PublicCrop.STATUS_REMOVED,
            to_status=PublicCrop.STATUS_PUBLISHED,
        ).exists())

        removed_list = self.client.get('/openfarmplanner/api/public-crops/?status=removed')
        self.assertEqual(removed_list.status_code, status.HTTP_200_OK)
        self.assertEqual([item['id'] for item in removed_list.data['results']], [public_crop.id])
        published_list = self.client.get('/openfarmplanner/api/public-crops/')
        self.assertEqual(published_list.status_code, status.HTTP_200_OK)
        self.assertEqual(published_list.data['results'], [])

    def test_moderator_can_restore_entry_after_rejected_species_is_proposed_again(self) -> None:
        moderator = User.objects.create_user(
            username='reproposed-restore-moderator',
            email='reproposed-restore-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        species = CropSpecies.objects.create(
            name='Revivable Restore Species',
            status=CropSpecies.STATUS_REJECTED,
            proposed_by=self.user,
        )
        public_crop = PublicCrop.objects.create(
            name=species.name,
            variety='Gold',
            crop_species=species,
            status=PublicCrop.STATUS_REMOVED,
            removal_reason=PublicCrop.REMOVAL_REASON_SPECIES_REJECTED,
            created_by=self.user,
        )
        # Re-proposing the exact rejected name revives the same CropSpecies row to proposed.
        self.client.force_authenticate(user=self.user)
        repropose_response = self.client.post(
            '/openfarmplanner/api/crop-species/',
            {'name': species.name},
            format='json',
        )
        self.assertEqual(
            repropose_response.status_code, status.HTTP_200_OK, repropose_response.data,
        )
        species.refresh_from_db()
        self.assertEqual(species.status, CropSpecies.STATUS_PROPOSED)

        self.client.force_authenticate(user=moderator)
        restore_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/restore/',
            {},
            format='json',
        )

        self.assertEqual(restore_response.status_code, status.HTTP_200_OK, restore_response.data)
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.status, PublicCrop.STATUS_PUBLISHED)
        self.assertEqual(public_crop.removal_reason, '')
        list_response = self.client.get('/openfarmplanner/api/public-crops/')
        self.assertEqual([item['id'] for item in list_response.data['results']], [public_crop.id])
        detail_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/')
        self.assertEqual(detail_response.status_code, status.HTTP_200_OK)
        self.assertEqual(detail_response.data['id'], public_crop.id)

    def test_moderator_can_restore_entry_after_rejected_species_is_approved(self) -> None:
        moderator = User.objects.create_user(
            username='approved-restore-moderator',
            email='approved-restore-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        species = CropSpecies.objects.create(
            name='Approved Restore Species',
            status=CropSpecies.STATUS_REJECTED,
            proposed_by=self.user,
        )
        public_crop = PublicCrop.objects.create(
            name=species.name,
            variety='Silver',
            crop_species=species,
            status=PublicCrop.STATUS_REMOVED,
            removal_reason=PublicCrop.REMOVAL_REASON_SPECIES_REJECTED,
            created_by=self.user,
        )
        species.status = CropSpecies.STATUS_PUBLISHED
        species.save(update_fields=['status'])

        self.client.force_authenticate(user=moderator)
        restore_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/restore/',
            {},
            format='json',
        )

        self.assertEqual(restore_response.status_code, status.HTTP_200_OK, restore_response.data)
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.status, PublicCrop.STATUS_PUBLISHED)
        list_response = self.client.get('/openfarmplanner/api/public-crops/')
        self.assertEqual([item['id'] for item in list_response.data['results']], [public_crop.id])
        detail_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/')
        self.assertEqual(detail_response.status_code, status.HTTP_200_OK)
        self.assertEqual(detail_response.data['id'], public_crop.id)

    def test_moderator_can_restore_entry_removed_for_other_reason_under_active_species(
        self,
    ) -> None:
        moderator = User.objects.create_user(
            username='other-reason-restore-moderator',
            email='other-reason-restore-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        species = CropSpecies.objects.create(
            name='Active Restore Species',
            status=CropSpecies.STATUS_PUBLISHED,
        )
        public_crop = PublicCrop.objects.create(
            name=species.name,
            variety='Classic',
            crop_species=species,
            status=PublicCrop.STATUS_REMOVED,
            removal_reason=PublicCrop.REMOVAL_REASON_TEST_DATA,
            created_by=self.user,
        )
        self.client.force_authenticate(user=moderator)

        restore_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/restore/',
            {},
            format='json',
        )

        self.assertEqual(restore_response.status_code, status.HTTP_200_OK, restore_response.data)
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.status, PublicCrop.STATUS_PUBLISHED)
        self.assertEqual(public_crop.removal_reason, '')
        detail_response = self.client.get(f'/openfarmplanner/api/public-crops/{public_crop.id}/')
        self.assertEqual(detail_response.status_code, status.HTTP_200_OK)

    def test_non_moderator_cannot_restore_a_removed_public_crop(self):
        public_crop = PublicCrop.objects.create(
            name='Tomato',
            variety='Roma',
            status=PublicCrop.STATUS_REMOVED,
            removal_reason=PublicCrop.REMOVAL_REASON_DUPLICATE,
            created_by=self.user,
        )

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/restore/',
            {},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.status, PublicCrop.STATUS_REMOVED)

    def test_removed_public_crops_are_hidden_from_the_default_list(self):
        moderator = User.objects.create_user(
            username='list-restore-moderator',
            email='list-restore-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        PublicCrop.objects.create(
            name='Tomato',
            variety='Roma',
            status=PublicCrop.STATUS_REMOVED,
            created_by=self.user,
        )
        self.client.force_authenticate(user=moderator)

        default_response = self.client.get('/openfarmplanner/api/public-crops/')
        self.assertEqual(default_response.status_code, status.HTTP_200_OK)
        self.assertEqual(default_response.data['results'], [])

        removed_response = self.client.get('/openfarmplanner/api/public-crops/?status=removed')
        self.assertEqual(removed_response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(removed_response.data['results']), 1)

    def test_non_moderator_cannot_list_removed_public_crops(self):
        PublicCrop.objects.create(
            name='Tomato',
            variety='Roma',
            status=PublicCrop.STATUS_REMOVED,
            created_by=self.user,
        )

        response = self.client.get('/openfarmplanner/api/public-crops/?status=removed')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['results'], [])

    def test_staff_crop_list_exposes_linked_public_crop_id_for_moderation(self):
        moderator = User.objects.create_user(
            username='list-moderator',
            email='list-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        ProjectMembership.objects.create(user=moderator, project=self.project, role='admin')
        public_crop = PublicCrop.objects.create(
            name='Lettuce',
            variety='Bijella',
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.user,
            source_project=self.project,
            source_project_crop=self.crop,
        )
        self.crop.source_public_crop = public_crop
        self.crop.source_public_version = public_crop.version
        self.crop.save(update_fields=['source_public_crop', 'source_public_version'])
        self.client.force_authenticate(user=moderator)

        response = self.client.get('/openfarmplanner/api/crops/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['results'][0]['owned_public_crop_id'], public_crop.id)
        self.assertEqual(response.data['results'][0]['owned_public_crop_role'], 'moderator')

    def test_contributor_crop_list_reports_the_contributor_role_for_their_public_entry(self):
        public_crop = PublicCrop.objects.create(
            name='Lettuce',
            variety='Bijella',
            status=PublicCrop.STATUS_PUBLISHED,
            published_at=datetime(2026, 3, 10, 12, 0, tzinfo=datetime_timezone.utc),
            created_by=self.user,
            source_project=self.project,
            source_project_crop=self.crop,
        )

        response = self.client.get('/openfarmplanner/api/crops/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['results'][0]['owned_public_crop_id'], public_crop.id)
        self.assertEqual(response.data['results'][0]['owned_public_crop_role'], 'contributor')

    def test_contributor_crop_list_ignores_withdrawn_or_removed_public_entries(self):
        for public_status in (PublicCrop.STATUS_WITHDRAWN, PublicCrop.STATUS_REMOVED):
            with self.subTest(public_status=public_status):
                PublicCrop.objects.filter(source_project_crop=self.crop).delete()
                PublicCrop.objects.create(
                    name='Lettuce',
                    variety='Bijella',
                    status=public_status,
                    published_at=datetime(2026, 3, 10, 12, 0, tzinfo=datetime_timezone.utc),
                    created_by=self.user,
                    source_project=self.project,
                    source_project_crop=self.crop,
                )

                response = self.client.get('/openfarmplanner/api/crops/')

                self.assertEqual(response.status_code, status.HTTP_200_OK)
                self.assertIsNone(response.data['results'][0]['owned_public_crop_id'])
                self.assertIsNone(response.data['results'][0]['owned_public_crop_role'])

    def test_crop_list_reports_no_public_library_role_without_a_linked_entry(self):
        response = self.client.get('/openfarmplanner/api/crops/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIsNone(response.data['results'][0]['owned_public_crop_id'])
        self.assertIsNone(response.data['results'][0]['owned_public_crop_role'])

    def test_moderator_removing_their_own_public_crop_withdraws_it_without_a_reason(self):
        moderator = User.objects.create_user(
            username='self-moderator',
            email='self-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        self.client.force_authenticate(user=moderator)
        public_crop = PublicCrop.objects.create(
            name='Tomato',
            variety='Roma',
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=moderator,
        )

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/remove/',
            {},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        public_crop.refresh_from_db()
        self.assertEqual(public_crop.status, PublicCrop.STATUS_WITHDRAWN)
        self.assertEqual(public_crop.removal_reason, '')

    def test_moderator_removing_a_foreign_public_crop_requires_a_reason(self):
        public_crop = PublicCrop.objects.create(
            name='Tomato',
            variety='Roma',
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.user,
        )

        moderator = User.objects.create_user(
            username='moderator-missing-reason',
            email='moderator-missing@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        self.client.force_authenticate(user=moderator)
        missing_reason_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/remove/',
            {},
            format='json',
        )
        self.assertEqual(missing_reason_response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(missing_reason_response.data['code'], 'removal_reason_required')

    def test_hard_delete_is_blocked_when_public_crop_has_imports_or_project_provenance(self):
        moderator = User.objects.create_user(
            username='delete-moderator',
            email='delete-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        self.client.force_authenticate(user=moderator)
        public_crop = PublicCrop.objects.create(
            name='Bean',
            variety='Canadian Wonder',
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.user,
            source_project=self.project,
            source_project_crop=self.crop,
        )
        Crop.objects.create(
            name='Bean',
            variety='Canadian Wonder',
            project=self.project,
            source_public_crop=public_crop,
            source_public_version=1,
            origin_type=Crop.ORIGIN_IMPORTED,
        )

        response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/hard-delete/', {}, format='json')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertTrue(PublicCrop.objects.filter(id=public_crop.id).exists())

    def test_admin_can_hard_delete_orphan_public_crop(self):
        moderator = User.objects.create_user(
            username='orphan-delete-moderator',
            email='orphan-delete-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        self.client.force_authenticate(user=moderator)
        public_crop = PublicCrop.objects.create(
            name='Orphan',
            variety='Test',
            status=PublicCrop.STATUS_REMOVED,
            created_by=None,
        )

        response = self.client.post(f'/openfarmplanner/api/public-crops/{public_crop.id}/hard-delete/', {}, format='json')

        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(PublicCrop.objects.filter(id=public_crop.id).exists())

    def test_default_destroy_route_is_blocked_for_non_moderators(self):
        public_crop = PublicCrop.objects.create(
            name='Radish',
            variety='Cherry Belle',
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=None,
        )

        response = self.client.delete(f'/openfarmplanner/api/public-crops/{public_crop.id}/')

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertTrue(PublicCrop.objects.filter(id=public_crop.id).exists())

    def test_default_destroy_route_enforces_provenance_safety_for_moderators(self):
        moderator = User.objects.create_user(
            username='destroy-route-moderator',
            email='destroy-route-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        self.client.force_authenticate(user=moderator)
        public_crop = PublicCrop.objects.create(
            name='Bean',
            variety='Canadian Wonder',
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.user,
            source_project=self.project,
            source_project_crop=self.crop,
        )
        Crop.objects.create(
            name='Bean',
            variety='Canadian Wonder',
            project=self.project,
            source_public_crop=public_crop,
            source_public_version=1,
            origin_type=Crop.ORIGIN_IMPORTED,
        )

        response = self.client.delete(f'/openfarmplanner/api/public-crops/{public_crop.id}/')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertTrue(PublicCrop.objects.filter(id=public_crop.id).exists())

    def test_default_destroy_route_permanently_deletes_orphan_crop_for_moderators(self):
        moderator = User.objects.create_user(
            username='destroy-route-orphan-moderator',
            email='destroy-route-orphan-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        self.client.force_authenticate(user=moderator)
        public_crop = PublicCrop.objects.create(
            name='Orphan',
            variety='DestroyRoute',
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=None,
        )

        response = self.client.delete(f'/openfarmplanner/api/public-crops/{public_crop.id}/')

        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(PublicCrop.objects.filter(id=public_crop.id).exists())


class CompactPublicCropListTest(DRFAPITestCase):
    """The opt-in compact library list serves identity fields only (#2747)."""

    url = '/openfarmplanner/api/public-crops/'

    def setUp(self):
        self.user = User.objects.create_user(
            username='compact-library', email='compact-library@example.com', password='testpass',
            is_active=True,
        )
        self.project = Project.objects.create(name='Compact Project', slug='compact-project')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        self.species = CropSpecies.objects.create(name='Compact lettuce')
        self.entry = PublicCrop.objects.create(
            name='Compact lettuce', variety='Bijella', crop_species=self.species,
            status=PublicCrop.STATUS_PUBLISHED, created_by=self.user,
            notes='Long note ' * 50, growth_duration_days=50,
        )
        Crop.objects.create(
            project=self.project, name='Compact lettuce', variety='Bijella',
            source_public_crop=self.entry,
        )

    def test_compact_list_omits_notes_translations_and_publisher_ids(self):
        full = self.client.get(self.url).data['results'][0]
        compact = self.client.get(self.url, {'compact': 'true'}).data['results'][0]

        self.assertEqual(compact['id'], self.entry.pk)
        self.assertEqual(compact['variety'], 'Bijella')
        self.assertEqual(compact['growth_duration_days'], 50)
        self.assertEqual(compact['project_import_status']['crop_name'], 'Compact lettuce (Bijella)')
        for omitted in ('notes', 'translations', 'trade_names', 'crop_species_translations'):
            self.assertNotIn(omitted, compact)
            self.assertIn(omitted, full)
        self.assertNotIn('source_project', compact)
        self.assertLess(len(str(compact)), len(str(full)) // 3)

    def test_compact_list_keeps_the_search_filters(self):
        PublicCrop.objects.create(
            name='Compact carrot', status=PublicCrop.STATUS_PUBLISHED, created_by=self.user,
        )

        found = self.client.get(self.url, {'compact': 'true', 'q': 'bijella'})

        self.assertEqual([row['id'] for row in found.data['results']], [self.entry.pk])

    def test_detail_ignores_the_compact_switch(self):
        detail = self.client.get(f'{self.url}{self.entry.pk}/', {'compact': 'true'})

        self.assertIn('notes', detail.data)


class PublicCropSearchApiTest(DRFAPITestCase):
    """The ``q`` search follows docs/search.md: accents aside, every term (#3456)."""

    url = '/openfarmplanner/api/public-crops/'

    def setUp(self) -> None:
        user = User.objects.create_user(
            username='library-search', email='library-search@example.com', password='testpass',
            is_active=True,
        )
        self.client.force_authenticate(user=user)
        family = PlantFamily.objects.get(botanical_name='Apiaceae')
        species = CropSpecies.objects.create(
            name='Prüfwurzel', scientific_name='Radix probans', eppo_code='RADPR',
        )
        CropSpeciesTranslation.objects.create(
            species=species, language_code='de', common_name='Prüfwurzel',
            synonyms=['Prüfmöhre'],
        )
        self.general = PublicCrop.objects.create(
            name='Prüfwurzel', crop_species=species, crop_family=family,
            status=PublicCrop.STATUS_PUBLISHED, created_by=user,
        )
        self.variety = PublicCrop.objects.create(
            name='Prüfwurzel', variety='Frühe Nantaise', crop_species=species,
            status=PublicCrop.STATUS_PUBLISHED, created_by=user,
        )
        PublicCropTradeName.objects.create(
            public_crop=self.variety, language_code='fr', name='Précoce dorée',
        )
        PublicCrop.objects.create(
            name='Draft', variety='Frühe', status=PublicCrop.STATUS_DRAFT, created_by=user,
        )

    def _ids(self, query: str) -> set[int]:
        response = self.client.get(self.url, {'q': query})
        self.assertEqual(response.status_code, 200)
        return {row['id'] for row in response.data['results']}

    def test_search_ignores_accents(self) -> None:
        both = {self.general.pk, self.variety.pk}
        for query in ('prufwurzel', 'PRÜFMOHRE', 'radix', 'radpr', 'prüf'):
            with self.subTest(query=query):
                self.assertEqual(self._ids(query), both)
        for query in ('fruhe', 'precoce doree', 'prufmohre nantaise', 'fruhe radix'):
            with self.subTest(query=query):
                self.assertEqual(self._ids(query), {self.variety.pk})
        for query in ('pruefmoehre', 'Pruefwurzel'):
            with self.subTest(query=query):
                self.assertEqual(self._ids(query), both)
        # The plant family is stored on the Kultur entry only.
        self.assertEqual(self._ids('apiacéae'), {self.general.pk})
        self.assertEqual(self._ids('gibtesnicht'), set())
        self.assertEqual(
            {entry.pk for entry in list_published_crops(query='fruhe radix')}, {self.variety.pk},
        )

    def test_what_the_column_search_found_is_still_found(self) -> None:
        # Naive plural stripping and "any word of an EPPO code" are not part of
        # the folded match; API and MCP clients keep both.
        both = {self.general.pk, self.variety.pk}
        self.assertEqual(self._ids('Prüfwurzeln'), both)
        self.assertEqual(self._ids('RADPR unknown'), both)


class PublicCropPendingSpeciesApiTest(DRFAPITestCase):
    """Entries published under a not-yet-reviewed species stay read-only.

    Publishing under a proposed species is deliberately allowed (the variety
    goes live provisionally), but every action that treats the species as
    settled reference data waits for the moderator's decision.
    """

    def setUp(self):
        self.user = User.objects.create_user(
            username='pending-species-user', email='pending-species@example.com', password='testpass', is_active=True,
        )
        self.project = Project.objects.create(name='Pending Project', slug='pending-project')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        self.pending_species = CropSpecies.objects.create(
            name='Tree onion', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.user,
        )
        self.pending_entry = PublicCrop.objects.create(
            name='Tree onion',
            variety='Egyptian',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.pending_species,
            created_by=self.user,
        )

    def test_serializer_exposes_the_pending_species_status(self):
        response = self.client.get(f'/openfarmplanner/api/public-crops/{self.pending_entry.id}/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['crop_species_status'], CropSpecies.STATUS_PROPOSED)

    def test_import_is_blocked_while_the_species_awaits_moderation(self):
        response = self.client.post(f'/openfarmplanner/api/public-crops/{self.pending_entry.id}/import/')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'crop_species_pending')
        self.assertFalse(Crop.objects.filter(project=self.project).exists())

    def test_starting_a_discussion_is_blocked_while_the_species_awaits_moderation(self):
        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{self.pending_entry.id}/discussion-topics/',
            {'title': 'Too early', 'body': 'Should not be possible yet.'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'crop_species_pending')
        self.assertFalse(PublicCropDiscussionTopic.objects.exists())

    def test_commenting_is_blocked_while_the_species_awaits_moderation(self):
        topic = PublicCropDiscussionTopic.objects.create(
            public_crop=self.pending_entry, title='Existing', created_by=self.user,
        )

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{self.pending_entry.id}/discussion-topics/{topic.id}/comments/',
            {'body': 'Should not be possible yet.'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'crop_species_pending')
        self.assertFalse(PublicCropDiscussionComment.objects.exists())

    def test_everything_unblocks_once_the_species_is_approved(self):
        self.pending_species.status = CropSpecies.STATUS_PUBLISHED
        self.pending_species.save(update_fields=['status'])

        import_response = self.client.post(f'/openfarmplanner/api/public-crops/{self.pending_entry.id}/import/')
        topic_response = self.client.post(
            f'/openfarmplanner/api/public-crops/{self.pending_entry.id}/discussion-topics/',
            {'title': 'Now allowed', 'body': 'Approved species.'},
            format='json',
        )

        self.assertEqual(import_response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(topic_response.status_code, status.HTTP_201_CREATED)

    def test_crop_detail_reports_its_own_entry_as_pending(self):
        imported = Crop.objects.create(
            name='Tree onion',
            variety='Egyptian',
            project=self.project,
            source_public_crop=self.pending_entry,
            source_public_version=1,
            origin_type=Crop.ORIGIN_IMPORTED,
        )

        response = self.client.get(f'/openfarmplanner/api/crops/{imported.id}/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(response.data['public_crop_species_pending'])

    def test_crop_detail_keeps_the_local_name_for_a_pending_species(self):
        imported = Crop.objects.create(
            name='t',
            variety='Egyptian',
            crop_species=self.pending_species,
            project=self.project,
            source_public_crop=self.pending_entry,
            source_public_version=1,
            origin_type=Crop.ORIGIN_IMPORTED,
        )

        response = self.client.get(f'/openfarmplanner/api/crops/{imported.id}/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['name'], 't')
        self.assertEqual(response.data['crop_display_name'], 't')
        self.assertEqual(response.data['crop_display_language_code'], '')
        self.assertTrue(response.data['public_crop_species_pending'])

    def test_crop_detail_keeps_the_local_name_for_a_rejected_species(self):
        """A rejected species keeps the proposer's free-text name, which may be
        an unrelated placeholder, so the crop's own name must still win."""
        rejected_species = CropSpecies.objects.create(
            name='PublishCopy 1787901718647',
            status=CropSpecies.STATUS_REJECTED,
            proposed_by=self.user,
        )
        crop = Crop.objects.create(
            name='test',
            variety='sorte',
            crop_species=rejected_species,
            project=self.project,
        )

        response = self.client.get(f'/openfarmplanner/api/crops/{crop.id}/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['crop_display_name'], 'test')
        self.assertEqual(response.data['crop_display_language_code'], '')

    def test_crop_detail_reports_no_pending_state_for_a_published_species(self):
        published_species = CropSpecies.objects.create(name='Lettuce', status=CropSpecies.STATUS_PUBLISHED)
        published_entry = PublicCrop.objects.create(
            name='Lettuce', variety='Bijella', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=published_species, created_by=self.user,
        )
        imported = Crop.objects.create(
            name='Lettuce',
            variety='Bijella',
            project=self.project,
            source_public_crop=published_entry,
            source_public_version=1,
            origin_type=Crop.ORIGIN_IMPORTED,
        )

        response = self.client.get(f'/openfarmplanner/api/crops/{imported.id}/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertFalse(response.data['public_crop_species_pending'])


class UnsupportedPublicCropFieldsErrorTest(DRFAPITestCase):
    """The unsupported-fields rejection must name only the rejected fields.

    It used to be a bare ``ValueError`` echoed back with ``str(error)``, which
    meant any unrelated ``ValueError`` raised further down — including one from
    a library, whose text is not ours to expose — would have been returned to
    the caller verbatim (CodeQL: information exposure through an exception).
    """

    def test_rejected_field_names_are_reported(self):
        from farm.services.public_crops import UnsupportedPublicCropFieldsError

        error = UnsupportedPublicCropFieldsError(['bogus_field', 'other_field'])

        self.assertEqual(error.code, 'unsupported_public_crop_fields')
        self.assertEqual(error.fields, ['bogus_field', 'other_field'])
        self.assertEqual(error.detail, 'Unsupported public crop fields: bogus_field, other_field')

    def test_the_service_raises_the_dedicated_error_not_a_bare_value_error(self):
        from farm.services.public_crops import (
            UnsupportedPublicCropFieldsError,
            update_public_crop_directly,
        )

        public_crop = PublicCrop.objects.create(
            name='Guarded', variety='Alpha', status=PublicCrop.STATUS_PUBLISHED
        )
        user = User.objects.create_user(
            username='editor-guard', email='editor-guard@example.com', password='pw', is_active=True
        )

        with self.assertRaises(UnsupportedPublicCropFieldsError) as caught:
            update_public_crop_directly(
                public_crop=public_crop, user=user, data={'not_editable': 'x'}
            )

        self.assertEqual(caught.exception.fields, ['not_editable'])

    def test_an_unrelated_value_error_is_no_longer_echoed_to_the_caller(self):
        """The whole point of the narrowing: a foreign ValueError must not leak."""
        from unittest.mock import patch

        public_crop = PublicCrop.objects.create(
            name='Leaky', variety='Beta', status=PublicCrop.STATUS_PUBLISHED
        )
        user = User.objects.create_user(
            username='editor-leak', email='editor-leak@example.com', password='pw', is_active=True
        )
        grant_established_trust(user)
        grant_public_library_moderator_access(user)
        self.client.force_authenticate(user=user)

        secret = 'invalid literal for int() with base 10: /srv/internal/secret/path'
        with patch(
            'farm.crops.views.public.update_public_crop_directly',
            side_effect=ValueError(secret),
        ):
            with self.assertRaises(ValueError):
                self.client.patch(
                    f'/openfarmplanner/api/public-crops/{public_crop.id}/',
                    {'notes': 'x'},
                    format='json',
                )


class PublicCropSpeciesRelinkApiTest(DRFAPITestCase):
    """The moderator-only "Kulturart korrigieren" correction of a wrong mapping.

    The action exists because an entry can be published under a species that is
    simply too broad or plainly wrong. Correcting that is a mapping fix, not an
    identity mutation, so it is moderator-gated and must leave `name` and the
    old species itself untouched. `variety` may be corrected alongside the
    species, since splitting a too-general species usually means each Sorte's
    variety needs relabelling too.
    """

    def setUp(self):
        self.moderator = User.objects.create_user(
            username='relink-moderator', email='relink-moderator@example.com', password='testpass', is_active=True,
        )
        grant_public_library_moderator_access(self.moderator)
        # A variety change is an identity mutation, so it needs the same admin
        # gate the ordinary edit form uses — the plain moderator above cannot
        # exercise it.
        self.admin = User.objects.create_user(
            username='relink-admin', email='relink-admin@example.com', password='testpass',
            is_active=True, is_staff=True,
        )
        self.contributor = User.objects.create_user(
            username='relink-contributor', email='relink-contributor@example.com', password='testpass', is_active=True,
        )
        self.project = Project.objects.create(name='Relink Project', slug='relink-project')
        ProjectMembership.objects.create(user=self.contributor, project=self.project, role='admin')
        self.broad_species = CropSpecies.objects.create(name='Bean')
        self.correct_species = CropSpecies.objects.create(name='Runner bean')
        self.source_crop = Crop.objects.create(
            name='Bean',
            variety='Neckarkoenigin',
            crop_species=self.broad_species,
            project=self.project,
        )
        self.sibling_crop = Crop.objects.create(
            name='Bean',
            variety='',
            crop_species=self.broad_species,
            project=self.project,
        )
        self.entry = PublicCrop.objects.create(
            name='Bean',
            variety='Neckarkoenigin',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.broad_species,
            created_by=self.contributor,
            source_project_crop=self.source_crop,
            source_project=self.project,
        )
        self.url = f'/openfarmplanner/api/public-crops/{self.entry.id}/relink-species/'

    def authenticate(self, user):
        self.client.force_authenticate(user=user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)

    def test_moderator_relinks_a_published_entry_to_another_species(self):
        self.authenticate(self.moderator)

        response = self.client.post(self.url, {'crop_species': self.correct_species.id}, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['relink_status'], 'relinked')
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.crop_species_id, self.correct_species.id)
        self.assertEqual(response.data['crop']['id'], self.entry.id)

    def _record_row_locks(self, action):
        """Return `(lock_of, has_select_related)` of every locking query the action runs.

        SQLite ignores row locks, so the PostgreSQL-only "FOR UPDATE on the
        nullable side of an outer join" failure is guarded by asserting that
        a lock combined with a nullable `select_related` is limited to the
        entry row.
        """
        from unittest.mock import patch

        from django.db.models.sql.compiler import SQLCompiler

        original = SQLCompiler.as_sql
        locks = []

        def recording(compiler, *args, **kwargs):
            query = compiler.query
            if query.select_for_update:
                locks.append((query.select_for_update_of, bool(query.select_related)))
            return original(compiler, *args, **kwargs)

        with patch.object(SQLCompiler, 'as_sql', recording):
            action()
        return locks

    def test_relink_locks_only_the_entry_row_despite_the_nullable_species_join(self):
        locks = self._record_row_locks(lambda: relink_public_crop_species(
            public_crop=self.entry, user=self.moderator, crop_species=self.correct_species,
        ))

        joined = [of for of, has_join in locks if has_join]
        self.assertTrue(joined)
        self.assertTrue(all(of == ('self',) for of in joined), locks)

    def test_reinstating_a_removed_entry_locks_only_the_entry_row(self):
        PublicCrop.objects.filter(pk=self.entry.pk).update(status=PublicCrop.STATUS_REMOVED)

        locks = self._record_row_locks(lambda: reinstate_removed_public_crop(
            public_crop=self.entry, user=self.moderator,
        ))

        joined = [of for of, has_join in locks if has_join]
        self.assertTrue(joined)
        self.assertTrue(all(of == ('self',) for of in joined), locks)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.status, PublicCrop.STATUS_PUBLISHED)

    def test_relink_derives_the_name_from_the_target_species_and_keeps_variety(self):
        self.authenticate(self.moderator)

        self.client.post(self.url, {'crop_species': self.correct_species.id}, format='json')

        self.entry.refresh_from_db()
        self.assertEqual(self.entry.name, 'Runner bean')
        self.assertEqual(self.entry.variety, 'Neckarkoenigin')

    def test_the_old_species_is_neither_deleted_nor_renamed(self):
        other_entry = PublicCrop.objects.create(
            name='Bean', variety='Borlotto', status=PublicCrop.STATUS_PUBLISHED, crop_species=self.broad_species,
        )
        self.authenticate(self.moderator)

        self.client.post(self.url, {'crop_species': self.correct_species.id}, format='json')

        self.broad_species.refresh_from_db()
        other_entry.refresh_from_db()
        self.assertEqual(self.broad_species.name, 'Bean')
        self.assertEqual(self.broad_species.status, CropSpecies.STATUS_PUBLISHED)
        self.assertEqual(other_entry.crop_species_id, self.broad_species.id)

    def test_the_relink_is_audited_as_a_revision_with_both_species(self):
        self.authenticate(self.moderator)

        self.client.post(self.url, {'crop_species': self.correct_species.id}, format='json')

        revision = self.entry.revisions.filter(
            action=PublicCropRevision.ACTION_SPECIES_RELINKED,
        ).first()
        self.assertIsNotNone(revision)
        self.assertEqual(revision.created_by_id, self.moderator.id)
        self.assertIsNotNone(revision.created_at)
        self.assertIn(
            {
                'field': 'crop_species',
                'old_value': self.broad_species.id,
                'new_value': self.correct_species.id,
            },
            revision.changed_fields,
        )

    def test_no_status_event_is_recorded_because_the_status_does_not_change(self):
        self.authenticate(self.moderator)

        self.client.post(self.url, {'crop_species': self.correct_species.id}, format='json')

        self.entry.refresh_from_db()
        self.assertEqual(self.entry.status, PublicCrop.STATUS_PUBLISHED)
        self.assertFalse(PublicCropStatusEvent.objects.filter(public_crop=self.entry).exists())

    def test_the_publishing_project_crops_keep_their_species(self):
        # #2762: a library correction never moves project crops by itself, not
        # even the publishing project's own group; that project is told instead.
        variety_sibling = Crop.objects.create(
            name='Bean', variety='Borlotto', crop_species=self.broad_species, project=self.project,
        )
        previous_revisions = EntityRevision.objects.filter(project=self.project).count()
        self.authenticate(self.moderator)

        response = self.client.post(
            self.url, {'crop_species': self.correct_species.id}, format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        for crop in (self.source_crop, self.sibling_crop, variety_sibling):
            crop.refresh_from_db()
            self.assertEqual(crop.crop_species_id, self.broad_species.id)
        self.assertEqual(
            EntityRevision.objects.filter(project=self.project).count(), previous_revisions,
        )
        notifications = Notification.objects.filter(
            notification_type=Notification.TYPE_CROP_LIBRARY_SPECIES_CHANGED,
            recipient=self.contributor,
        )
        self.assertEqual(notifications.count(), 1)
        self.assertEqual(notifications.get().context['project_id'], self.project.id)

    def test_a_crop_group_of_another_species_is_not_dragged_along(self):
        unrelated_species = CropSpecies.objects.create(name='Soybean')
        unrelated_crop = Crop.objects.create(
            name='Bean', variety='Tofu', crop_species=unrelated_species, project=self.project,
        )
        self.authenticate(self.moderator)

        self.client.post(self.url, {'crop_species': self.correct_species.id}, format='json')

        unrelated_crop.refresh_from_db()
        self.assertEqual(unrelated_crop.crop_species_id, unrelated_species.id)

    def test_a_colliding_identity_is_rejected_with_the_same_409_shape(self):
        conflicting = PublicCrop.objects.create(
            name='Runner bean',
            variety='Neckarkoenigin',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.correct_species,
        )
        self.authenticate(self.moderator)

        response = self.client.post(self.url, {'crop_species': self.correct_species.id}, format='json')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'public_crop_variety_conflict')
        self.assertEqual(response.data['conflicting_public_crop_id'], conflicting.id)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.crop_species_id, self.broad_species.id)

    def test_a_non_moderator_may_not_relink_even_their_own_entry(self):
        self.authenticate(self.contributor)

        response = self.client.post(self.url, {'crop_species': self.correct_species.id}, format='json')

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(response.data['code'], 'moderator_required')

    def test_relinking_to_the_current_species_is_rejected(self):
        self.authenticate(self.moderator)

        response = self.client.post(self.url, {'crop_species': self.broad_species.id}, format='json')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'crop_species_unchanged')

    def test_the_current_species_with_a_changed_variety_is_accepted(self):
        """Splitting a too-general species usually means re-labelling the Sorte too,
        not just moving it, so a variety change alone must not be treated as a no-op."""
        self.authenticate(self.admin)

        response = self.client.post(
            self.url,
            {'crop_species': self.broad_species.id, 'variety': 'Neckarkoenigin (Busch)'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['relink_status'], 'relinked')
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.crop_species_id, self.broad_species.id)
        self.assertEqual(self.entry.variety, 'Neckarkoenigin (Busch)')

    def test_relinking_to_the_current_species_and_variety_is_still_rejected(self):
        self.authenticate(self.moderator)

        response = self.client.post(
            self.url,
            {'crop_species': self.broad_species.id, 'variety': self.entry.variety},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'crop_species_unchanged')

    def test_a_plain_moderator_cannot_change_the_variety(self):
        """Renaming a variety mutates a locked identity field — the same admin
        gate `update_public_crop_directly` uses applies here too, even though
        the relink action itself is moderator-gated."""
        self.authenticate(self.moderator)

        response = self.client.post(
            self.url,
            {'crop_species': self.correct_species.id, 'variety': 'Kelvedon Marvel'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(response.data['code'], 'public_crop_identity_admin_required')
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.crop_species_id, self.broad_species.id)
        self.assertEqual(self.entry.variety, 'Neckarkoenigin')

    def test_a_plain_moderator_can_still_relink_the_species_alone(self):
        self.authenticate(self.moderator)

        response = self.client.post(self.url, {'crop_species': self.correct_species.id}, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.crop_species_id, self.correct_species.id)
        self.assertEqual(self.entry.variety, 'Neckarkoenigin')

    def test_the_species_and_variety_can_change_together(self):
        self.authenticate(self.admin)
        self.entry.seed_type = 'f1_hybrid'
        self.entry.save(update_fields=['seed_type'])

        response = self.client.post(
            self.url,
            {'crop_species': self.correct_species.id, 'variety': 'Kelvedon Marvel'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.crop_species_id, self.correct_species.id)
        self.assertEqual(self.entry.variety, 'Kelvedon Marvel')
        self.assertEqual(self.entry.seed_type, 'f1_hybrid')

    def test_conversion_to_general_clears_seed_type_and_allows_edits_and_import(self):
        grant_established_trust(self.admin)
        self.authenticate(self.admin)
        self.entry.seed_type = 'f1_hybrid'
        self.entry.save(update_fields=['seed_type'])
        self.source_crop.seed_type = 'f1_hybrid'
        self.source_crop.save(update_fields=['seed_type'])
        before = ensure_public_crop_revision(self.entry)

        response = self.client.post(self.url, {
            'crop_species': self.correct_species.pk, 'variety': ' ',
        }, format='json')

        self.assertEqual(response.status_code, 200, response.data)
        self.entry.refresh_from_db()
        self.assertEqual((self.entry.variety, self.entry.seed_type), ('', ''))
        self.assertEqual(self.entry.version, before.version + 1)
        revision = self.entry.revisions.get(version=self.entry.version)
        self.assertEqual(revision.action, PublicCropRevision.ACTION_SPECIES_RELINKED)
        self.assertEqual(revision.snapshot['seed_type'], '')
        self.assertIn({
            'field': 'seed_type', 'old_value': 'f1_hybrid', 'new_value': '',
        }, revision.changed_fields)
        before.refresh_from_db()
        self.assertEqual(before.snapshot['seed_type'], 'f1_hybrid')
        self.source_crop.refresh_from_db()
        self.assertEqual(self.source_crop.variety, 'Neckarkoenigin')
        self.assertEqual(self.source_crop.seed_type, 'f1_hybrid')

        entry_url = f'/openfarmplanner/api/public-crops/{self.entry.pk}/'
        edited = self.client.patch(entry_url, {'notes': 'General culture note'}, format='json')
        self.assertEqual(edited.status_code, 200, edited.data)
        self.assertEqual(edited.data['seed_type'], '')

        receiving = Project.objects.create(name='General import', slug='general-import')
        ProjectMembership.objects.create(user=self.contributor, project=receiving, role='admin')
        self.client.force_authenticate(user=self.contributor)
        imported = self.client.post(f'{entry_url}import/', {}, format='json',
                                    HTTP_X_PROJECT_ID=str(receiving.pk))
        self.assertEqual(imported.status_code, 201, imported.data)
        crop = Crop.objects.get(pk=imported.data['crop']['id'], project=receiving)
        self.assertEqual((crop.variety, crop.seed_type), ('', ''))
        self.assertEqual(crop.notes, 'General culture note')

    def test_conversion_to_general_no_longer_depends_on_the_publishing_project(self):
        # The publishing project's own general Kultur of the target species used
        # to block the correction, because the project group moved along. Since
        # #2762 only the library moves, so the project's crops stay as they are.
        self.authenticate(self.admin)
        self.entry.seed_type = 'f1_hybrid'
        self.entry.save(update_fields=['seed_type'])
        Crop.objects.create(
            name='Runner bean', variety='', project=self.project, crop_species=self.correct_species,
        )
        previous_project_revisions = EntityRevision.objects.filter(project=self.project).count()

        response = self.client.post(self.url, {
            'crop_species': self.correct_species.pk, 'variety': '',
        }, format='json')

        self.assertEqual(response.status_code, 200, response.data)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.variety, '')
        self.assertEqual(self.entry.crop_species_id, self.correct_species.pk)
        self.assertEqual(self.entry.seed_type, '')
        for crop in (self.source_crop, self.sibling_crop):
            crop.refresh_from_db()
            self.assertEqual(crop.crop_species_id, self.broad_species.pk)
        self.assertEqual(
            EntityRevision.objects.filter(project=self.project).count(), previous_project_revisions,
        )

    def test_a_variety_change_that_collides_is_rejected_with_the_same_409_shape(self):
        conflicting = PublicCrop.objects.create(
            name='Runner bean',
            variety='Kelvedon Marvel',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.correct_species,
        )
        self.authenticate(self.admin)

        response = self.client.post(
            self.url,
            {'crop_species': self.correct_species.id, 'variety': 'Kelvedon Marvel'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'public_crop_variety_conflict')
        self.assertEqual(response.data['conflicting_public_crop_id'], conflicting.id)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.crop_species_id, self.broad_species.id)
        self.assertEqual(self.entry.variety, 'Neckarkoenigin')

    def test_the_name_derives_from_the_target_species_even_when_the_variety_changes(self):
        self.authenticate(self.admin)

        self.client.post(
            self.url,
            {'crop_species': self.correct_species.id, 'variety': 'Kelvedon Marvel'},
            format='json',
        )

        self.entry.refresh_from_db()
        self.assertEqual(self.entry.name, 'Runner bean')

    def test_a_rejected_species_is_not_a_valid_mapping_target(self):
        rejected = CropSpecies.objects.create(name='Beanish', status=CropSpecies.STATUS_REJECTED)
        self.authenticate(self.moderator)

        response = self.client.post(self.url, {'crop_species': rejected.id}, format='json')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'crop_species_rejected')

    def test_the_moderator_note_is_recorded_even_when_the_relink_applies_at_once(self):
        self.authenticate(self.moderator)

        self.client.post(
            self.url,
            {'crop_species': self.correct_species.id, 'note': 'Bean was too broad.'},
            format='json',
        )

        record = self.entry.species_relink_requests.get()
        self.assertEqual(record.status, PublicCropSpeciesRelinkRequest.STATUS_COMPLETED)
        self.assertEqual(record.note, 'Bean was too broad.')
        self.assertEqual(record.from_crop_species_id, self.broad_species.id)
        self.assertEqual(record.to_crop_species_id, self.correct_species.id)
        self.assertEqual(record.requested_by_id, self.moderator.id)

    def test_a_rejected_relink_leaves_no_record_behind(self):
        PublicCrop.objects.create(
            name='Runner bean',
            variety='Neckarkoenigin',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.correct_species,
        )
        self.authenticate(self.moderator)

        response = self.client.post(self.url, {'crop_species': self.correct_species.id}, format='json')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertFalse(self.entry.species_relink_requests.exists())

    def test_a_removed_entry_cannot_be_relinked(self):
        self.entry.status = PublicCrop.STATUS_REMOVED
        self.entry.save(update_fields=['status'])
        self.authenticate(self.moderator)

        response = self.client.post(self.url, {'crop_species': self.correct_species.id}, format='json')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)


class PublicCropSpeciesRelinkProposalTest(DRFAPITestCase):
    """Relinking onto a species that has to be proposed first.

    The correction waits for the proposal: linking the entry to a `proposed`
    species right away would block import/update/discussion for everyone and
    would pull the entry into the rejected-species removal sweep.
    """

    def setUp(self):
        self.moderator = User.objects.create_user(
            username='proposal-moderator', email='proposal-moderator@example.com', password='testpass', is_active=True,
        )
        grant_public_library_moderator_access(self.moderator)
        self.project = Project.objects.create(name='Proposal Project', slug='proposal-project')
        ProjectMembership.objects.create(user=self.moderator, project=self.project, role='admin')
        self.client.force_authenticate(user=self.moderator)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        self.broad_species = CropSpecies.objects.create(name='Broadleaf kale')
        self.proposed_species = CropSpecies.objects.create(
            name='Vertusleaf kale', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.moderator,
        )
        CropSpeciesTranslation.objects.create(
            species=self.proposed_species, language_code='de', common_name='Wirsingblatt',
        )
        CropSpeciesTranslation.objects.create(
            species=self.proposed_species, language_code='en', common_name='Vertusleaf kale',
        )
        self.entry = PublicCrop.objects.create(
            name='Broadleaf kale',
            variety='Vertus',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.broad_species,
            created_by=self.moderator,
        )
        self.url = f'/openfarmplanner/api/public-crops/{self.entry.id}/relink-species/'

    def approve_proposed_species(self):
        return self.client.post(
            f'/openfarmplanner/api/crop-species/{self.proposed_species.id}/approve/',
            {'translations': [
                {'language_code': 'de', 'common_name': 'Wirsingblatt'},
                {'language_code': 'en', 'common_name': 'Vertusleaf kale'},
                {'language_code': 'fr', 'common_name': 'Chou Vertus'},
                {'language_code': 'es', 'common_name': 'Col Vertus'},
            ]},
            format='json',
        )

    def test_a_proposed_target_parks_the_relink_instead_of_applying_it(self):
        response = self.client.post(self.url, {'crop_species': self.proposed_species.id}, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['relink_status'], 'pending_species_proposal')
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.crop_species_id, self.broad_species.id)
        self.assertEqual(response.data['relink_request']['status'], 'pending')

    def test_approving_the_species_completes_the_relink_without_repeating_it(self):
        self.client.post(self.url, {'crop_species': self.proposed_species.id}, format='json')

        approval = self.approve_proposed_species()

        self.assertEqual(approval.status_code, status.HTTP_200_OK, approval.data)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.crop_species_id, self.proposed_species.id)
        self.assertEqual(
            self.entry.species_relink_requests.get().status,
            PublicCropSpeciesRelinkRequest.STATUS_COMPLETED,
        )

    def test_a_variety_change_parked_with_the_proposal_applies_on_approval(self):
        # A variety change is an identity mutation and needs the admin gate
        # `update_public_crop_directly` uses; `self.moderator` above is not
        # an admin. Being staff also satisfies the moderator checks the rest
        # of this flow (filing the request, approving the species) needs.
        admin = User.objects.create_user(
            username='proposal-admin', email='proposal-admin@example.com', password='testpass',
            is_active=True, is_staff=True,
        )
        self.client.force_authenticate(user=admin)

        self.client.post(
            self.url,
            {'crop_species': self.proposed_species.id, 'variety': 'Vertus (Winter)'},
            format='json',
        )

        approval = self.approve_proposed_species()

        self.assertEqual(approval.status_code, status.HTTP_200_OK, approval.data)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.crop_species_id, self.proposed_species.id)
        self.assertEqual(self.entry.variety, 'Vertus (Winter)')

    def test_approved_conversion_to_general_clears_seed_type_in_the_new_revision(self):
        self.moderator.is_staff = True
        self.moderator.save(update_fields=['is_staff'])
        self.entry.seed_type = 'f1_hybrid'
        self.entry.save(update_fields=['seed_type'])
        before = ensure_public_crop_revision(self.entry)

        parked = self.client.post(self.url, {
            'crop_species': self.proposed_species.pk, 'variety': '',
        }, format='json')
        self.assertEqual(parked.status_code, 200, parked.data)
        self.assertEqual(parked.data['relink_status'], 'pending_species_proposal')
        self.entry.refresh_from_db()
        self.assertEqual((self.entry.seed_type, self.entry.version), ('f1_hybrid', before.version))
        self.assertEqual(self.entry.variety, 'Vertus')

        approval = self.approve_proposed_species()

        self.assertEqual(approval.status_code, 200, approval.data)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.crop_species_id, self.proposed_species.pk)
        self.assertEqual((self.entry.variety, self.entry.seed_type), ('', ''))
        self.assertEqual(self.entry.version, before.version + 1)
        revision = self.entry.revisions.get(version=self.entry.version)
        self.assertEqual(revision.snapshot['seed_type'], '')
        self.assertEqual(
            self.entry.species_relink_requests.get().status,
            PublicCropSpeciesRelinkRequest.STATUS_COMPLETED,
        )
        before.refresh_from_db()
        self.assertEqual(before.snapshot['seed_type'], 'f1_hybrid')

    def test_rejecting_the_species_drops_the_parked_relink_and_keeps_the_entry(self):
        self.client.post(self.url, {'crop_species': self.proposed_species.id}, format='json')

        rejection = self.client.post(
            f'/openfarmplanner/api/crop-species/{self.proposed_species.id}/reject/', {}, format='json',
        )

        self.assertEqual(rejection.status_code, status.HTTP_200_OK)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.crop_species_id, self.broad_species.id)
        self.assertEqual(self.entry.status, PublicCrop.STATUS_PUBLISHED)
        self.assertEqual(
            self.entry.species_relink_requests.get().status,
            PublicCropSpeciesRelinkRequest.STATUS_CANCELLED,
        )

    def test_a_second_request_supersedes_the_first_instead_of_queueing(self):
        other_proposed = CropSpecies.objects.create(
            name='Spitzleaf kale', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.moderator,
        )

        self.client.post(self.url, {'crop_species': self.proposed_species.id}, format='json')
        self.client.post(self.url, {'crop_species': other_proposed.id}, format='json')

        pending = self.entry.species_relink_requests.filter(
            status=PublicCropSpeciesRelinkRequest.STATUS_PENDING,
        )
        self.assertEqual(pending.count(), 1)
        self.assertEqual(pending.get().to_crop_species_id, other_proposed.id)

    def test_an_identity_conflict_appearing_first_cancels_the_parked_relink(self):
        self.client.post(self.url, {'crop_species': self.proposed_species.id}, format='json')
        PublicCrop.objects.create(
            name='Vertusleaf kale',
            variety='Vertus',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.proposed_species,
        )

        self.approve_proposed_species()

        self.entry.refresh_from_db()
        self.assertEqual(self.entry.crop_species_id, self.broad_species.id)
        self.assertEqual(
            self.entry.species_relink_requests.get().status,
            PublicCropSpeciesRelinkRequest.STATUS_CANCELLED,
        )

    def test_rejecting_the_species_tells_the_moderator_the_correction_was_dropped(self):
        self.client.post(self.url, {'crop_species': self.proposed_species.id}, format='json')

        self.client.post(
            f'/openfarmplanner/api/crop-species/{self.proposed_species.id}/reject/', {}, format='json',
        )

        notification = Notification.objects.filter(
            recipient=self.moderator,
            notification_type=Notification.TYPE_PUBLIC_CROP_SPECIES_RELINK_CANCELLED,
        ).first()
        self.assertIsNotNone(notification)
        self.assertEqual(notification.context['name'], self.entry.name)
        self.assertEqual(notification.context['species_name'], self.proposed_species.name)
        self.assertEqual(notification.target_id, self.entry.id)

    def test_a_conflict_at_approval_time_tells_the_moderator_too(self):
        self.client.post(self.url, {'crop_species': self.proposed_species.id}, format='json')
        PublicCrop.objects.create(
            name='Vertusleaf kale',
            variety='Vertus',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.proposed_species,
        )

        self.approve_proposed_species()

        self.assertTrue(Notification.objects.filter(
            recipient=self.moderator,
            notification_type=Notification.TYPE_PUBLIC_CROP_SPECIES_RELINK_CANCELLED,
        ).exists())

    def test_a_superseded_correction_is_not_announced_as_a_broken_promise(self):
        other_proposed = CropSpecies.objects.create(
            name='Spitzleaf kale', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.moderator,
        )

        self.client.post(self.url, {'crop_species': self.proposed_species.id}, format='json')
        self.client.post(self.url, {'crop_species': other_proposed.id}, format='json')

        self.assertFalse(Notification.objects.filter(
            notification_type=Notification.TYPE_PUBLIC_CROP_SPECIES_RELINK_CANCELLED,
        ).exists())


class LibrarySpeciesCorrectionNotificationTest(DRFAPITestCase):
    """Projects linked to a corrected entry are told once, and nothing in them moves (#2762).

    Before #2762 a correction moved the publishing project's whole crop group
    and only spoke up when inherited values changed. Now the library entry
    moves alone; every project linked to it, the publishing one included, gets
    one notification per member and keeps its crops as they are.
    """

    def setUp(self):
        self.moderator = User.objects.create_user(
            username='reassign-moderator', email='reassign-moderator@example.com',
            password='testpass', is_active=True,
        )
        grant_public_library_moderator_access(self.moderator)
        self.owner = User.objects.create_user(
            username='reassign-owner', email='reassign-owner@example.com',
            password='testpass', is_active=True,
        )
        self.collaborator = User.objects.create_user(
            username='reassign-collaborator', email='reassign-collaborator@example.com',
            password='testpass', is_active=True,
        )
        self.importer = User.objects.create_user(
            username='reassign-importer', email='reassign-importer@example.com',
            password='testpass', is_active=True,
        )
        self.outsider = User.objects.create_user(
            username='reassign-outsider', email='reassign-outsider@example.com',
            password='testpass', is_active=True,
        )
        self.project = Project.objects.create(name='Reassign Project', slug='reassign-project')
        ProjectMembership.objects.create(user=self.owner, project=self.project, role='admin')
        ProjectMembership.objects.create(
            user=self.collaborator, project=self.project, role='member',
        )
        self.other_project = Project.objects.create(name='Importing Project', slug='importing')
        ProjectMembership.objects.create(
            user=self.importer, project=self.other_project, role='admin',
        )
        self.broad_species = CropSpecies.objects.create(name='Chard-like greens')
        self.correct_species = CropSpecies.objects.create(name='Swiss chard')
        self.same_name_general = Crop.objects.create(
            name='Mangold', variety='', crop_species=self.broad_species, project=self.project,
        )
        self.variety = Crop.objects.create(
            name='Mangold', variety='Lucullus', crop_species=self.broad_species,
            project=self.project,
        )
        self.entry = PublicCrop.objects.create(
            name='Mangold', variety='Lucullus', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.broad_species, created_by=self.owner,
            source_project_crop=self.variety, source_project=self.project,
        )
        self.imported = Crop.objects.create(
            name='Mangold', variety='Lucullus', crop_species=self.broad_species,
            project=self.other_project, source_public_crop=self.entry,
        )
        self.client.force_authenticate(user=self.moderator)
        self.url = f'/openfarmplanner/api/public-crops/{self.entry.id}/relink-species/'

    def relink(self, species=None):
        return self.client.post(
            self.url, {'crop_species': (species or self.correct_species).id}, format='json',
        )

    def change_notifications(self):
        return Notification.objects.filter(
            notification_type=Notification.TYPE_CROP_LIBRARY_SPECIES_CHANGED,
        )

    def test_no_project_crop_moves_and_no_value_changes(self):
        response = self.relink()

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        for crop in (self.same_name_general, self.variety, self.imported):
            crop.refresh_from_db()
            self.assertEqual(crop.crop_species_id, self.broad_species.id)
        self.assertFalse(Notification.objects.filter(
            notification_type=Notification.TYPE_CROP_SPECIES_REASSIGNED,
        ).exists())

    def test_every_member_of_every_linked_project_is_told_once(self):
        self.relink()

        recipients = list(self.change_notifications().values_list('recipient_id', flat=True))
        self.assertCountEqual(recipients, [self.owner.id, self.collaborator.id, self.importer.id])
        self.assertNotIn(self.outsider.id, recipients)

    def test_the_notification_names_the_project_the_crops_and_both_species(self):
        self.relink()

        notification = self.change_notifications().get(recipient=self.owner)
        self.assertEqual(notification.context['change_kind'], 'relink')
        self.assertEqual(notification.context['status'], 'committed')
        self.assertEqual(notification.context['project_name'], 'Reassign Project')
        self.assertEqual(notification.context['crop_ids'], [self.variety.id])
        self.assertEqual(notification.context['count'], 1)
        self.assertEqual(notification.context['from_names'], 'Chard-like greens')
        self.assertEqual(notification.context['to_names'], 'Swiss chard')
        self.assertEqual(notification.target_type, Notification.TARGET_CROP)
        self.assertEqual(notification.target_id, self.variety.id)

    def test_a_name_only_repair_notifies_nobody(self):
        self.entry.name = 'Stale name'
        self.entry.save(update_fields=['name', 'name_normalized'])

        response = self.relink(self.broad_species)

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertFalse(self.change_notifications().exists())

    def test_an_unlinked_entry_notifies_nobody(self):
        self.entry.source_project_crop = None
        self.entry.save(update_fields=['source_project_crop'])
        self.imported.source_public_crop = None
        self.imported.save(update_fields=['source_public_crop'])

        self.relink()

        self.assertFalse(self.change_notifications().exists())

    def test_the_update_notice_offers_no_name_only_update_after_the_move(self):
        self.imported.source_public_version = self.entry.version
        self.imported.save(update_fields=['source_public_version'])

        self.relink()

        self.imported.refresh_from_db()
        self.assertFalse(has_pending_public_crop_update(self.imported))

    def test_taking_over_a_later_update_keeps_the_crop_species_and_name(self):
        self.imported.source_public_version = self.entry.version
        self.imported.save(update_fields=['source_public_version'])
        self.relink()
        self.entry.refresh_from_db()
        self.entry.growth_duration_days = 77
        self.entry.version += 1
        self.entry.save(update_fields=['growth_duration_days', 'version'])
        self.imported.refresh_from_db()
        self.assertTrue(has_pending_public_crop_update(self.imported))

        _apply_public_crop_update(crop=self.imported, public_crop=self.entry)

        self.imported.refresh_from_db()
        self.assertEqual(self.imported.growth_duration_days, 77)
        self.assertEqual(self.imported.crop_species_id, self.broad_species.id)
        self.assertEqual(self.imported.name, 'Mangold')


class PublicCropFieldSyncApiTest(DRFAPITestCase):
    """Field-by-field sync between a linked crop and its public entry.

    Covers the link confirmation's pulled fields (`link-public-crop` with
    `pull_fields`) and the combined pull/push of `public-sync`.
    """

    def setUp(self):
        self.user = User.objects.create_user(
            username='sync-user', email='sync@example.com', password='testpass', is_active=True,
        )
        self.other_user = User.objects.create_user(
            username='sync-other', email='sync-other@example.com', password='testpass',
            is_active=True,
        )
        self.project = Project.objects.create(name='Sync Project', slug='sync-project')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        grant_established_trust(self.user)
        record_acceptance(self.user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        self.species = CropSpecies.objects.create(name='Spinach')
        self.entry = PublicCrop.objects.create(
            name='Spinat',
            variety='',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species,
            created_by=self.other_user,
            growth_duration_days=40,
            harvest_duration_days=20,
            notes='Public notes',
        )
        self.kultur = Crop.objects.create(
            name='Spinat',
            variety='',
            growth_duration_days=55,
            harvest_duration_days=20,
            notes='My notes',
            project=self.project,
        )

    def _link(self, crop, pull_fields):
        return self.client.post(
            f'/openfarmplanner/api/crops/{crop.id}/link-public-crop/',
            {'public_crop_id': self.entry.id, 'pull_fields': pull_fields},
            format='json',
        )

    def _sync(self, crop, *, pull_fields=(), push_fields=(), base_version=None):
        return self.client.post(
            f'/openfarmplanner/api/crops/{crop.id}/public-sync/',
            {
                'public_crop_id': self.entry.id,
                'pull_fields': list(pull_fields),
                'push_fields': list(push_fields),
                'base_version': base_version if base_version is not None else self.entry.version,
            },
            format='json',
        )

    def test_taken_library_name_of_a_renamed_copy_is_not_pullable(self):
        for variety, reason in (('Matador', 'crop_variety_conflict'), ('', 'crop_name_conflict')):
            with self.subTest(variety=variety):
                self.entry.variety = variety
                self.entry.save()
                name = f'Spinat {reason}'
                self.entry.name = name
                self.entry.save()
                Crop.objects.create(project=self.project, name=name, variety=variety)
                copied = Crop.objects.create(
                    project=self.project, name=f'{name} (2)', variety=variety,
                    growth_duration_days=40, harvest_duration_days=20, notes='My notes',
                )
                copied.source_public_crop = self.entry
                copied.source_public_version = self.entry.version
                copied.save()

                preview = self.client.get(
                    f'/openfarmplanner/api/crops/{copied.id}/public-sync/',
                    {'public_crop_id': self.entry.id},
                )
                rows = {row['field']: row for row in preview.data['changes']}
                self.assertEqual(rows['name']['pull_blocked_reason'], reason)
                self.assertIsNone(rows['notes']['pull_blocked_reason'])

                response = self._sync(copied, pull_fields=['notes'])
                self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
                copied.refresh_from_db()
                self.assertEqual(copied.name, f'{name} (2)')
                self.assertFalse(copied.is_modified_from_source)

    def test_variety_pull_and_initial_link_reject_duplicates_without_any_writes(self):
        from farm.history.project_restore import ensure_project_checkpoint
        from farm.models import Supplier

        self.entry.variety = "New"
        self.entry.save()
        supplier = Supplier.objects.create(project=self.project, name="Identity supplier")
        for supplier_value in (supplier, None):
            with self.subTest(supplier=supplier_value):
                name = f'Spinach {supplier_value.pk if supplier_value else "none"}'
                self.entry.name = name
                self.entry.save()
                crop = Crop.objects.create(
                    project=self.project,
                    name=name,
                    variety="Old",
                    supplier=supplier_value,
                    library_pinned_fields=["notes"],
                    notes="Keep private",
                    harvest_duration_days=27,
                )
                Crop.objects.create(
                    project=self.project, name=name, variety="New", supplier=supplier_value
                )
                models = (
                    Crop,
                    EntityRevision,
                    PublicCrop,
                    PublicCropRevision,
                    PublicCropChangeProposal,
                    CropCompanion,
                )
                ensure_project_checkpoint(self.project)
                for operation in ('link', 'sync'):
                    if operation == 'sync':
                        crop.source_public_crop = self.entry
                        crop.source_public_version = self.entry.version
                        crop.save()
                    before = {
                        model: list(model._base_manager.order_by('pk').values()) for model in models
                    }
                    response = (
                        self._link(crop, ['variety', 'growth_duration_pre_cultivation_days'])
                        if operation == 'link' else self._sync(
                            crop, pull_fields=['variety', 'growth_duration_pre_cultivation_days'],
                            push_fields=['harvest_duration_days'],
                        )
                    )
                    self.assertEqual(response.status_code, 409, response.data)
                    self.assertEqual(response.data['code'], 'crop_variety_conflict')
                    self.assertEqual({
                        model: list(model._base_manager.order_by('pk').values()) for model in models
                    }, before)

    def test_sync_rejects_general_name_conflict_without_mutating_either_crop(self):
        imported = Crop.objects.create(
            project=self.project, name='Spinat (2)', variety='', crop_species=self.species,
            source_public_crop=self.entry, source_public_version=self.entry.version,
            derived_from_public_crop=self.entry, origin_type=Crop.ORIGIN_IMPORTED,
            notes='Preserved private import notes', growth_duration_days=55,
            harvest_duration_days=27, library_pinned_fields=['notes'],
        )
        package = SeedPackage.objects.create(
            crop=imported, project=self.project, size_value='25.0', size_unit='g',
        )
        crops_before = list(Crop.objects.filter(project=self.project).order_by('id').values())
        entry_before = PublicCrop.objects.filter(pk=self.entry.pk).values().get()
        revisions_before = list(EntityRevision.objects.filter(project=self.project).values())
        public_revisions_before = list(PublicCropRevision.objects.values())
        for _ in range(2):
            response = self._sync(
                imported, pull_fields=['name', 'growth_duration_days'],
                push_fields=['harvest_duration_days'],
            )
            self.assertEqual(response.status_code, 409, response.data)
            self.assertEqual(response.data['code'], 'crop_name_conflict')
            self.assertEqual(
                list(Crop.objects.filter(project=self.project).order_by('id').values()),
                crops_before,
            )
            self.assertEqual(
                PublicCrop.objects.filter(pk=self.entry.pk).values().get(), entry_before,
            )
            history_after = list(EntityRevision.objects.filter(project=self.project).values())
            self.assertEqual(history_after, revisions_before)
            self.assertEqual(list(PublicCropRevision.objects.values()), public_revisions_before)
            self.assertFalse(PublicCropChangeProposal.objects.exists())
            package.refresh_from_db()
            self.assertEqual(package.crop_id, imported.pk)

    def test_sync_constraint_fallback_rolls_back_public_and_private_writes(self):
        from unittest.mock import patch

        from django.db import IntegrityError
        from django.db.models import QuerySet

        self.kultur.source_public_crop = self.entry
        self.kultur.source_public_version = self.entry.version
        self.kultur.harvest_duration_days = 27
        self.kultur.library_pinned_fields = ['notes']
        self.kultur.save()
        crops_before = list(Crop.objects.filter(project=self.project).values())
        entries_before = list(PublicCrop.objects.values())
        revisions_before = list(EntityRevision.objects.filter(project=self.project).values())
        public_revisions_before = list(PublicCropRevision.objects.values())
        update = QuerySet.update
        for recognized in (True, False):
            failure = IntegrityError(
                'duplicate key violates constraint "unique_general_crop_name_per_project"'
                if recognized else 'Unrelated synthetic integrity failure'
            )

            def fail_final_metadata(queryset, failure=failure, **kwargs):
                if queryset.model is Crop and {
                    'source_public_crop', 'source_public_version',
                    'is_modified_from_source', 'rejected_public_version',
                }.issubset(kwargs):
                    raise failure
                return update(queryset, **kwargs)

            with self.subTest(recognized=recognized), patch.object(
                QuerySet, 'update', new=fail_final_metadata,
            ):
                if recognized:
                    response = self._sync(
                        self.kultur, pull_fields=['growth_duration_days'],
                        push_fields=['harvest_duration_days'],
                    )
                    self.assertEqual(response.status_code, 409, response.data)
                    self.assertEqual(response.data['code'], 'crop_name_conflict')
                else:
                    with self.assertRaises(IntegrityError):
                        self._sync(self.kultur, pull_fields=['growth_duration_days'],
                                   push_fields=['harvest_duration_days'])
            self.assertEqual(list(Crop.objects.filter(project=self.project).values()), crops_before)
            self.assertEqual(list(PublicCrop.objects.values()), entries_before)
            history_after = list(EntityRevision.objects.filter(project=self.project).values())
            self.assertEqual(history_after, revisions_before)
            self.assertEqual(list(PublicCropRevision.objects.values()), public_revisions_before)
            self.assertFalse(PublicCropChangeProposal.objects.exists())

    def test_link_with_pulled_fields_changes_only_those_fields(self):
        response = self._link(self.kultur, ['growth_duration_pre_cultivation_days'])

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.source_public_crop_id, self.entry.id)
        self.assertEqual(self.kultur.growth_duration_days, 40)
        # Not chosen: stays the user's value, to be pushed afterwards.
        self.assertEqual(self.kultur.notes, 'My notes')
        # The baseline is the entry's version at link time, so the remaining
        # difference is a local change to contribute, not a pending pull.
        self.assertEqual(self.kultur.source_public_version, self.entry.version)
        self.assertTrue(self.kultur.is_modified_from_source)
        self.assertFalse(response.data['public_update_available'])
        self.assertIsNone(response.data['public_publish_blocked_reason'])

    def _initial_resolution(self, **overrides):
        data = {
            'public_crop_id': self.entry.pk,
            'base_version': self.entry.version,
            'expected_updated_at': self.kultur.updated_at.isoformat(),
            'pull_fields': ['growth_duration_days'],
            'push_fields': ['harvest_duration_days'],
            'pin_fields': ['notes'],
        }
        return self.client.post(
            f'/openfarmplanner/api/crops/{self.kultur.pk}/link-public-crop/',
            {**data, **overrides}, format='json',
        )

    def test_initial_link_history_restores_the_final_resolved_baseline(self):
        self.kultur.harvest_duration_days = 27
        self.kultur.save()
        response = self._initial_resolution()
        self.assertEqual(response.status_code, 200, response.data)
        self.kultur.refresh_from_db()
        self.entry.refresh_from_db()
        linked_revision = EntityRevision.objects.filter(
            project=self.project, entity_type='crop', object_id=self.kultur.pk,
        ).latest('id')
        self.assertEqual(linked_revision.snapshot['source_public_version'], self.entry.version)
        self.assertFalse(linked_revision.snapshot['is_modified_from_source'])
        self.assertEqual(linked_revision.snapshot['library_pinned_fields'], ['notes'])
        self.assertIn('source_public_version', linked_revision.changed_fields)
        unlinked = self.client.post(
            f'/openfarmplanner/api/crops/{self.kultur.pk}/unlink-public-crop/', {}, format='json',
        )
        self.assertEqual(unlinked.status_code, 200, unlinked.data)
        restored = self.client.post(
            f'/openfarmplanner/api/crops/{self.kultur.pk}/restore/',
            {'history_id': linked_revision.pk}, format='json',
        )
        self.assertEqual(restored.status_code, 200, restored.data)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.source_public_version, self.entry.version)
        self.assertFalse(self.kultur.is_modified_from_source)
        self.assertFalse(restored.data['public_update_available'])
        self.assertEqual(self.kultur.library_pinned_fields, ['notes'])
        self.assertEqual(self.kultur.growth_duration_days, 40)
        self.assertEqual(self.kultur.harvest_duration_days, 27)

    def test_initial_link_resolves_pull_explicit_share_and_private_pin_together(self):
        self.kultur.harvest_duration_days = 27
        self.kultur.save()
        response = self._initial_resolution()
        self.assertEqual(response.status_code, 200, response.data)
        self.kultur.refresh_from_db()
        self.entry.refresh_from_db()
        self.assertEqual(self.kultur.growth_duration_days, 40)
        self.assertEqual(self.entry.harvest_duration_days, 27)
        self.assertEqual(self.entry.notes, 'Public notes')
        self.assertEqual(self.kultur.notes, 'My notes')
        self.assertEqual(self.kultur.library_pinned_fields, ['notes'])
        self.assertEqual(self.kultur.source_public_crop_id, self.entry.pk)
        self.assertEqual(self.kultur.source_public_version, self.entry.version)
        self.assertFalse(self.kultur.is_modified_from_source)
        self.assertFalse(response.data['public_update_available'])
        self.assertEqual(response.data['public_publish_blocked_reason'], 'no_local_changes')
        self.assertFalse(PublicCropChangeProposal.objects.filter(public_crop=self.entry).exists())

    @override_settings(CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED=True)
    def test_initial_link_share_is_recorded_as_a_live_contribution_with_trust_on(self):
        self.kultur.harvest_duration_days = 27
        self.kultur.save()
        response = self._initial_resolution()
        self.assertEqual(response.status_code, 200, response.data)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.harvest_duration_days, 27)
        # A trusted contributor's change to an unprotected value is published
        # directly and recorded as a live contribution, never queued (#2419).
        proposals = PublicCropChangeProposal.objects.filter(public_crop=self.entry)
        self.assertEqual(
            list(proposals.values_list('status', 'proposed_data')),
            [(PublicCropChangeProposal.STATUS_LIVE, {'harvest_duration_days': 27})],
        )

    def test_initial_share_requires_consent_and_keeps_both_rows_unchanged_on_failure(self):
        DocumentConsent.objects.filter(user=self.user).delete()
        original_version = self.entry.version
        response = self._initial_resolution()
        self.assertEqual(response.status_code, 400, response.data)
        self.assertEqual(response.data['code'], 'public_library_terms_required')
        self.kultur.refresh_from_db()
        self.entry.refresh_from_db()
        self.assertIsNone(self.kultur.source_public_crop_id)
        self.assertEqual(self.kultur.growth_duration_days, 55)
        self.assertEqual(self.kultur.library_pinned_fields, [])
        self.assertEqual(self.entry.version, original_version)

    def test_initial_share_rejects_stale_local_snapshot_before_publishing(self):
        response = self._initial_resolution(expected_updated_at='2000-01-01T00:00:00Z')
        self.assertEqual(response.status_code, 409, response.data)
        self.kultur.refresh_from_db()
        self.entry.refresh_from_db()
        self.assertIsNone(self.kultur.source_public_crop_id)
        self.assertEqual(self.entry.harvest_duration_days, 20)

    def test_initial_share_records_explicit_consent_and_rejects_moderated_contributors(self):
        DocumentConsent.objects.filter(user=self.user).delete()
        response = self._initial_resolution(accepted_public_library_terms=True)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertTrue(DocumentConsent.objects.filter(
            user=self.user, document=DocumentConsent.DOCUMENT_PUBLIC_LIBRARY,
        ).exists())
        restricted = User.objects.create_user(username='restricted-link', password='testpass')
        ProjectMembership.objects.create(user=restricted, project=self.project, role='admin')
        # An account a moderator restricted to review never shares directly,
        # whether or not risk-based contributions are active (#2419).
        AccountTrustProfile.objects.create(
            user=restricted, trust_level=AccountTrustProfile.TRUST_REVIEW_REQUIRED,
        )
        self.client.force_authenticate(user=restricted)
        # A separate unlinked target ensures permission, rather than its prior
        # link, is what refuses the attempted publication.
        self.kultur = Crop.objects.create(
            project=self.project, name='Restricted test', notes='Private',
        )
        response = self._initial_resolution(accepted_public_library_terms=True)
        self.assertEqual(response.status_code, 403, response.data)
        self.assertEqual(response.data['code'], 'public_library_direct_edit_required')
        self.kultur.refresh_from_db()
        self.assertIsNone(self.kultur.source_public_crop_id)
        self.assertFalse(PublicCropChangeProposal.objects.filter(public_crop=self.entry).exists())

    def test_initial_share_and_consent_roll_back_if_the_final_consent_write_fails(self):
        from unittest import mock

        DocumentConsent.objects.filter(user=self.user).delete()
        self.kultur.harvest_duration_days = 27
        self.kultur.save()
        original_version = self.entry.version
        with mock.patch(
            'farm.crops.views.crops.record_acceptance', side_effect=RuntimeError('rollback'),
        ):
            with self.assertRaises(RuntimeError):
                self._initial_resolution(accepted_public_library_terms=True)
        self.kultur.refresh_from_db()
        self.entry.refresh_from_db()
        self.assertIsNone(self.kultur.source_public_crop_id)
        self.assertEqual(self.kultur.growth_duration_days, 55)
        self.assertEqual(self.kultur.library_pinned_fields, [])
        self.assertEqual(self.entry.harvest_duration_days, 20)
        self.assertEqual(self.entry.version, original_version)
        self.assertFalse(PublicCropRevision.objects.filter(public_crop=self.entry).exists())

    def test_initial_share_rejects_missing_confirmations_and_invalid_selections(self):
        cases = [
            ({'base_version': None}, 409),
            ({'expected_updated_at': None}, 409),
            ({'base_version': self.entry.version + 1}, 409),
            ({'push_fields': ['notes']}, 400),  # Overlaps its private pin.
            ({'push_fields': ['display_color']}, 400),
            ({'push_fields': ['expected_yield']}, 400),  # Empty local value.
            ({'push_fields': 'notes'}, 400),
        ]
        for overrides, expected_status in cases:
            with self.subTest(overrides=overrides):
                response = self._initial_resolution(**overrides)
                self.assertEqual(response.status_code, expected_status, response.data)
                self.kultur.refresh_from_db()
                self.entry.refresh_from_db()
                self.assertIsNone(self.kultur.source_public_crop_id)
                self.assertEqual(self.kultur.growth_duration_days, 55)
                self.assertEqual(self.entry.harvest_duration_days, 20)

    def test_initial_resolution_preserves_twelve_varieties_plans_and_live_inheritance(self):
        from farm.models import PlantingPlan
        from farm.services.crop_inheritance import resolve_crop_field

        varieties = [Crop.objects.create(
            project=self.project, name=self.entry.name, crop_species=self.species,
            variety=f'Resolution variety {index}', growth_duration_days=105 if index == 0 else None,
        ) for index in range(12)]
        plans = [PlantingPlan.objects.create(
            project=self.project, crop=variety, planting_date=datetime(2026, 5, 15).date(),
        ) for variety in varieties]
        self.kultur.harvest_duration_days = 27
        self.kultur.save()
        response = self._initial_resolution()
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(Crop.objects.filter(project=self.project).count(), 13)
        self.assertEqual(list(PlantingPlan.objects.filter(pk__in=[p.pk for p in plans])
                              .order_by('pk').values_list('crop_id', flat=True)),
                         [variety.pk for variety in varieties])
        for index, variety in enumerate(varieties):
            variety = Crop.objects.get(pk=variety.pk)
            self.assertEqual(variety.growth_duration_days, 105 if index == 0 else None)
            self.assertEqual(
                resolve_crop_field(variety, GROWTH_FIELD), 105 if index == 0 else 40,
            )
        self.kultur.refresh_from_db()
        self.kultur.harvest_duration_days = 28
        self.kultur.save()
        self.assertTrue(self.kultur.is_modified_from_source)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.harvest_duration_days, 27)

    def test_initial_germination_pins_ignore_only_their_compatibility_projection(self):
        self.entry.germination_temperature_requirement = 'cold_stratification'
        self.entry.germination_light_requirement = 'light'
        self.entry.save()
        for index, field in enumerate((
            'germination_temperature_requirement', 'germination_light_requirement',
            'germination_types',
        )):
            with self.subTest(field=field):
                project = Project.objects.create(
                    name=f'Pin compatibility {index}', slug=f'pin-{index}',
                )
                ProjectMembership.objects.create(user=self.user, project=project, role='admin')
                self.client.defaults['HTTP_X_PROJECT_ID'] = str(project.pk)
                self.kultur = Crop.objects.create(
                    project=project, name=self.entry.name, growth_duration_days=40,
                    harvest_duration_days=20, notes='Public notes',
                    germination_temperature_requirement='cold_stratification',
                    germination_light_requirement='light',
                )
                response = self._initial_resolution(
                    pull_fields=[], push_fields=[], pin_fields=[field],
                )
                self.assertEqual(response.status_code, 200, response.data)
                self.kultur.refresh_from_db()
                self.assertFalse(self.kultur.is_modified_from_source)
                replacement = {
                    'germination_temperature_requirement': 'frost_treatment',
                    'germination_light_requirement': 'dark',
                    'germination_types': ['frost', 'dark'],
                }[field]
                setattr(self.kultur, field, replacement)
                self.kultur.save()
                self.kultur.refresh_from_db()
                self.assertFalse(self.kultur.is_modified_from_source)
                self.assertFalse(has_pending_public_crop_update(self.kultur, self.entry))
                if field == 'germination_temperature_requirement':
                    self.kultur.germination_light_requirement = 'dark'
                elif field == 'germination_light_requirement':
                    self.kultur.germination_temperature_requirement = 'frost_treatment'
                else:
                    self.kultur.growth_duration_days = 41
                self.kultur.save()
                self.kultur.refresh_from_db()
                self.assertTrue(self.kultur.is_modified_from_source)

    def _different_germination_requirements(self):
        self.entry.germination_temperature_requirement = 'cold_stratification'
        self.entry.germination_light_requirement = 'light'
        self.entry.save()
        self.kultur.germination_temperature_requirement = 'frost_treatment'
        self.kultur.germination_light_requirement = 'dark'
        self.kultur.save()

    def test_initial_canonical_pin_survives_pulling_the_compatibility_list(self):
        self._different_germination_requirements()
        preview = self.client.get(
            f'/openfarmplanner/api/crops/{self.kultur.pk}/public-sync/',
            {'public_crop_id': self.entry.pk},
        )
        fields = [change['field'] for change in preview.data['changes']
                  if change['field'] != 'germination_temperature_requirement']
        fields.append('germination_types')
        response = self._initial_resolution(
            pull_fields=fields, push_fields=[], pin_fields=['germination_temperature_requirement'],
        )
        self.assertEqual(response.status_code, 200, response.data)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.germination_temperature_requirement, 'frost_treatment')
        self.assertEqual(self.kultur.germination_light_requirement, 'light')
        self.assertEqual(self.kultur.library_pinned_fields, ['germination_temperature_requirement'])
        self.assertFalse(self.kultur.is_modified_from_source)

    def test_initial_sharing_cannot_overlap_a_pin_through_compatibility_fields(self):
        self._different_germination_requirements()
        for pins, shares in [
            (['germination_temperature_requirement'], ['germination_types']),
            (['germination_types'], ['germination_temperature_requirement']),
        ]:
            with self.subTest(pins=pins):
                response = self._initial_resolution(
                    pull_fields=[], push_fields=shares, pin_fields=pins,
                )
                self.assertEqual(response.status_code, 400, response.data)
                self.kultur.refresh_from_db()
                self.entry.refresh_from_db()
                self.assertIsNone(self.kultur.source_public_crop_id)
                self.assertEqual(
                    self.entry.germination_temperature_requirement, 'cold_stratification',
                )

    def test_preview_uses_independent_germination_axes_for_unambiguous_legacy_values(self):
        self._different_germination_requirements()
        response = self.client.get(
            f'/openfarmplanner/api/crops/{self.kultur.pk}/public-sync/',
            {'public_crop_id': self.entry.pk},
        )
        fields = {change['field'] for change in response.data['changes']}
        self.assertNotIn('germination_types', fields)
        self.assertTrue({
            'germination_temperature_requirement', 'germination_light_requirement',
        }.issubset(fields))
        response = self._initial_resolution(
            pull_fields=[GROWTH_FIELD], push_fields=['germination_light_requirement'],
            pin_fields=['notes', 'germination_temperature_requirement'],
        )
        self.assertEqual(response.status_code, 200, response.data)
        self.kultur.refresh_from_db()
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.germination_temperature_requirement, 'cold_stratification')
        self.assertEqual(self.entry.germination_light_requirement, 'dark')
        self.assertEqual(self.kultur.germination_temperature_requirement, 'frost_treatment')
        self.assertFalse(self.kultur.is_modified_from_source)
        PublicCrop.objects.filter(pk=self.entry.pk).update(
            germination_temperature_requirement='', germination_types=['cold', 'frost', 'dark'],
        )
        response = self.client.get(
            f'/openfarmplanner/api/crops/{self.kultur.pk}/public-sync/',
            {'public_crop_id': self.entry.pk},
        )
        legacy = next(change for change in response.data['changes']
                      if change['field'] == 'germination_types')
        self.assertFalse(legacy['pinned'])  # One private axis does not pin the other one.

    def test_initial_shares_cannot_be_changed_by_pulling_an_overlapping_legacy_projection(self):
        self._different_germination_requirements()
        response = self._initial_resolution(
            pull_fields=['germination_types'], push_fields=['germination_temperature_requirement'],
            pin_fields=[],
        )
        self.assertEqual(response.status_code, 400, response.data)
        self.kultur.refresh_from_db()
        self.entry.refresh_from_db()
        self.assertIsNone(self.kultur.source_public_crop_id)
        self.assertEqual(self.entry.germination_temperature_requirement, 'cold_stratification')

    def test_copy_only_import_rejects_explicit_shares(self):
        response = self.client.post(
            f'/openfarmplanner/api/crops/{self.kultur.pk}/copy-public-crop/',
            {'public_crop_id': self.entry.pk, 'base_version': self.entry.version,
             'expected_updated_at': self.kultur.updated_at.isoformat(),
             'pull_fields': ['growth_duration_days'], 'push_fields': ['harvest_duration_days']},
            format='json',
        )
        self.assertEqual(response.status_code, 400, response.data)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.growth_duration_days, 55)
        self.assertIsNone(self.kultur.source_public_crop_id)

    def test_link_rejects_fields_outside_the_compared_set(self):
        response = self._link(self.kultur, ['display_color'])

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['fields'], ['display_color'])
        self.kultur.refresh_from_db()
        self.assertIsNone(self.kultur.source_public_crop_id)

    def test_link_and_pull_roll_back_together(self):
        from unittest import mock

        from farm.services.public_crops import link_project_crop_to_public_reference

        with mock.patch(
            'farm.services.public_crops.sync_crop_species_across_crop_group',
            side_effect=RuntimeError('boom'),
        ):
            with self.assertRaises(RuntimeError):
                link_project_crop_to_public_reference(
                    crop=self.kultur, public_crop=self.entry, pull_fields=[GROWTH_FIELD],
                )

        self.kultur.refresh_from_db()
        self.assertIsNone(self.kultur.source_public_crop_id)
        self.assertEqual(self.kultur.growth_duration_days, 55)

    def test_pulling_an_inherited_equal_value_creates_no_override(self):
        variety_entry = PublicCrop.objects.create(
            name='Spinat',
            variety='Matador',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species,
            created_by=self.other_user,
            growth_duration_days=55,
            harvest_duration_days=30,
        )
        self.kultur.crop_species = self.species
        self.kultur.save()
        sorte = Crop.objects.create(
            name='Spinat', variety='Matador', crop_species=self.species, project=self.project,
        )
        self.assertIsNone(sorte.growth_duration_days)

        response = self.client.post(
            f'/openfarmplanner/api/crops/{sorte.id}/link-public-crop/',
            {
                'public_crop_id': variety_entry.id,
                'pull_fields': ['growth_duration_pre_cultivation_days', 'harvest_duration_days'],
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        sorte.refresh_from_db()
        # 55 is what the Sorte already inherits from its Kultur: no raw copy.
        self.assertIsNone(sorte.growth_duration_days)
        self.assertIn('growth_duration_pre_cultivation_days', response.data['inherited_fields'])
        # 30 differs from the inherited 20, so it becomes the Sorte's own value.
        self.assertEqual(sorte.harvest_duration_days, 30)
        self.assertFalse(sorte.is_modified_from_source)
        self.assertEqual(response.data['public_publish_blocked_reason'], 'no_local_changes')

    def test_sync_pulls_and_pushes_in_one_step_and_resolves_to_up_to_date(self):
        self._link(self.kultur, [])
        self.entry.refresh_from_db()
        previous_version = self.entry.version

        response = self._sync(
            self.kultur, pull_fields=['growth_duration_days'], push_fields=['notes'],
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['operation'], 'synced')
        self.entry.refresh_from_db()
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.growth_duration_days, 40)
        self.assertEqual(self.entry.notes, 'My notes')
        # Only the pushed field changed publicly.
        self.assertEqual(self.entry.growth_duration_days, 40)
        self.assertEqual(self.entry.version, previous_version + 1)
        revision = self.entry.revisions.get(version=self.entry.version)
        self.assertEqual([change['field'] for change in revision.changed_fields], ['notes'])
        self.assertEqual(self.kultur.source_public_version, self.entry.version)
        crop_data = response.data['crop']
        self.assertFalse(crop_data['public_update_available'])
        self.assertEqual(crop_data['public_publish_blocked_reason'], 'no_local_changes')
        self.assertFalse(crop_data['public_change_proposal_pending'])

    def test_sync_with_everything_from_the_library_creates_no_public_version(self):
        self._link(self.kultur, [])
        self.entry.refresh_from_db()
        previous_version = self.entry.version
        revision_count = self.entry.revisions.count()

        response = self._sync(self.kultur, pull_fields=['growth_duration_days', 'notes'])

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.version, previous_version)
        self.assertEqual(self.entry.revisions.count(), revision_count)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.notes, 'Public notes')
        self.assertEqual(response.data['crop']['public_publish_blocked_reason'], 'no_local_changes')

        replay = self._sync(self.kultur, pull_fields=['growth_duration_days', 'notes'])
        self.assertEqual(replay.status_code, 200, replay.data)
        metrics = build_crop_library_operations(timezone.now(), excluded_project_ids=set())
        self.assertEqual(metrics.linked_updates, OperationTotal(1, 1))

    def test_sync_preview_lists_differences_and_what_may_be_pushed(self):
        self._link(self.kultur, [])

        response = self.client.get(
            f'/openfarmplanner/api/crops/{self.kultur.id}/public-sync/',
            {'public_crop_id': self.entry.id},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        changes = {change['field']: change for change in response.data['changes']}
        self.assertEqual(set(changes), {'growth_duration_pre_cultivation_days', 'notes'})
        self.assertEqual(changes['growth_duration_pre_cultivation_days']['local_value'], 55)
        self.assertEqual(changes['growth_duration_pre_cultivation_days']['public_value'], 40)
        self.assertTrue(changes['notes']['pushable'])
        self.assertFalse(response.data['requires_moderation'])

    def test_sync_rejects_a_stale_base_version(self):
        self._link(self.kultur, [])

        response = self._sync(
            self.kultur, push_fields=['notes'], base_version=self.entry.version + 5,
        )

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'stale_public_crop_version')

    def test_sync_refuses_a_variety_rename_on_a_foreign_entry(self):
        variety_entry = PublicCrop.objects.create(
            name='Spinat',
            variety='Matador',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species,
            created_by=self.other_user,
        )
        sorte = Crop.objects.create(
            name='Spinat', variety='Matador F1', crop_species=self.species, project=self.project,
        )
        self.client.post(
            f'/openfarmplanner/api/crops/{sorte.id}/link-public-crop/',
            {'public_crop_id': variety_entry.id, 'pull_fields': []},
            format='json',
        )

        response = self.client.post(
            f'/openfarmplanner/api/crops/{sorte.id}/public-sync/',
            {'public_crop_id': variety_entry.id, 'push_fields': ['variety']},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'public_crop_sync_field_not_pushable')
        variety_entry.refresh_from_db()
        self.assertEqual(variety_entry.variety, 'Matador')

    def test_moderated_push_becomes_a_proposal_and_marks_the_crop(self):
        new_user = User.objects.create_user(
            username='sync-new', email='sync-new@example.com', password='testpass', is_active=True,
        )
        ProjectMembership.objects.create(user=new_user, project=self.project, role='admin')
        record_acceptance(new_user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)
        self.client.force_authenticate(user=new_user)
        self._link(self.kultur, [])
        self.entry.refresh_from_db()
        previous_version = self.entry.version

        response = self._sync(
            self.kultur, pull_fields=['growth_duration_days'], push_fields=['notes'],
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['operation'], 'pending_moderation')
        proposal = PublicCropChangeProposal.objects.get(public_crop=self.entry)
        self.assertEqual(proposal.kind, PublicCropChangeProposal.KIND_EDIT)
        self.assertEqual(proposal.proposed_by, new_user)
        self.assertEqual(proposal.proposed_data, {'notes': 'My notes'})
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.version, previous_version)
        self.assertEqual(self.entry.notes, 'Public notes')
        self.kultur.refresh_from_db()
        # The pull still applies right away.
        self.assertEqual(self.kultur.growth_duration_days, 40)
        crop_data = response.data['crop']
        self.assertTrue(crop_data['public_change_proposal_pending'])
        # Still a local change to contribute — the frontend shows the pending
        # proposal instead of offering the same push again.
        self.assertIsNone(crop_data['public_publish_blocked_reason'])

    def test_sync_preview_answers_for_a_link_candidate(self):
        response = self.client.get(
            f'/openfarmplanner/api/crops/{self.kultur.id}/public-sync/',
            {'public_crop_id': self.entry.id},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        fields = {change['field'] for change in response.data['changes']}
        self.assertEqual(fields, {'growth_duration_pre_cultivation_days', 'notes'})
        self.kultur.refresh_from_db()
        self.assertIsNone(self.kultur.source_public_crop_id)

    def test_sync_apply_requires_the_linked_entry(self):
        response = self._sync(self.kultur, push_fields=['notes'])

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'public_crop_not_linked')


class PublicCropSeedTypeTest(DRFAPITestCase):
    """``seed_type`` travels with variety entries and never touches a species-level one."""

    def setUp(self):
        self.user = User.objects.create_user(
            username='seed-type-user', email='seed-type@example.com',
            password='testpass', is_active=True,
        )
        self.project = Project.objects.create(name='Seed Type Project', slug='seed-type-project')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        grant_established_trust(self.user)
        # These tests cover the library editor's mechanics, which only moderators use (#2417).
        grant_public_library_moderator_access(self.user)
        record_acceptance(self.user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        self.species = CropSpecies.objects.create(name='Tomato')
        self.sorte = Crop.objects.create(
            name='Tomate', variety='Sacher', crop_species=self.species, seed_type='f1_hybrid',
            growth_duration_days=70, harvest_duration_days=30, project=self.project,
        )

    def _entry(self, variety: str = '', **kwargs) -> PublicCrop:
        return PublicCrop.objects.create(
            name='Tomate', variety=variety, status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species, created_by=self.user,
            growth_duration_days=70, harvest_duration_days=30, **kwargs,
        )

    def _linked_to(self, entry: PublicCrop, **kwargs) -> Crop:
        Crop.objects.filter(pk=self.sorte.pk).update(
            source_public_crop=entry, source_public_version=entry.version, **kwargs,
        )
        self.sorte.refresh_from_db()
        return self.sorte

    @staticmethod
    def _submit_proposal(client, entry, data, *, explicit=False, **headers):
        url = f'/openfarmplanner/api/public-crops/{entry.pk}/'
        if explicit:
            return client.post(f'{url}change-proposals/', {
                'summary': 'Cultivation update', 'proposed_data': data,
            }, format='json', **headers)
        return client.patch(url, data, format='json', **headers)

    def _new_account_client(
        self, *, moderator: bool = True, username: str = 'new-seed-contributor',
    ) -> tuple[User, APIClient]:
        """A new-trust session; a moderator one still has its editor writes queued."""
        user = User.objects.create_user(
            username=username, email=f'{username}@example.com',
            password='testpass', is_active=True,
        )
        if moderator:
            grant_public_library_moderator_access(user)
        client = APIClient()
        client.force_login(user)
        return user, client

    def _token_client(self, scope):
        _token, raw_token = ProjectApiToken.create_token(
            user=self.user, project=self.project, name=f'Seed proposal {scope}', scope=scope,
        )
        client = APIClient()
        client.credentials(
            HTTP_AUTHORIZATION=f'Bearer {raw_token}', HTTP_X_CLIENT_DECLARED_TYPE='agent',
        )
        return client

    def test_seed_type_proposals_from_a_new_session_require_moderator_approval(self):
        new_user, session = self._new_account_client()
        _outsider, outsider = self._new_account_client(moderator=False, username='seed-outsider')
        grant_public_library_moderator_access(self.user)
        for explicit, expected_status in ((False, 202), (True, 201)):
            with self.subTest(explicit=explicit):
                entry = self._entry(variety=f'Sacher {explicit}', seed_type='open_pollinated')
                original_version = entry.version
                response = self._submit_proposal(
                    session, entry, {'seed_type': 'f1_hybrid'}, explicit=explicit,
                )
                self.assertEqual(response.status_code, expected_status, response.data)
                proposal = entry.change_proposals.get()
                self.assertEqual(proposal.proposed_by, new_user)
                self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
                self.assertEqual(proposal.proposed_data, {'seed_type': 'f1_hybrid'})
                self.assertFalse(proposal.origin_api)
                entry.refresh_from_db()
                self.assertEqual(entry.seed_type, 'open_pollinated')
                self.assertEqual(entry.version, original_version)

                approve = (
                    f'/openfarmplanner/api/public-crops/{entry.pk}/'
                    f'change-proposals/{proposal.pk}/approve/'
                )
                denied = outsider.post(approve, {}, format='json')
                self.assertEqual(denied.status_code, 403, denied.data)
                approved = self.client.post(approve, reviewed_approval(proposal.pk), format='json')
                self.assertEqual(approved.status_code, 200, approved.data)
                entry.refresh_from_db()
                self.assertEqual(entry.seed_type, 'f1_hybrid')
                self.assertEqual(entry.version, original_version + 1)

    def test_seed_type_proposal_on_token_surface_requires_write_scope(self):
        entry = self._entry(variety='Roma', seed_type='open_pollinated')
        change = {'seed_type': 'f1_hybrid'}
        original_version = entry.version
        read_client = self._token_client(ProjectApiToken.SCOPE_READ)
        write_client = self._token_client(ProjectApiToken.SCOPE_WRITE)
        self.assertEqual(self._submit_proposal(read_client, entry, change).status_code, 403)
        self.assertEqual(self._submit_proposal(
            write_client, entry, change, explicit=True,
        ).status_code, 403)
        self.assertFalse(entry.change_proposals.exists())

        response = self._submit_proposal(write_client, entry, change)
        self.assertEqual(response.status_code, 202, response.data)
        proposal = entry.change_proposals.get()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(proposal.proposed_data, change)
        self.assertEqual(proposal.proposed_by, self.user)
        self.assertTrue(proposal.origin_api)
        self.assertTrue(proposal.origin_declared_agent)
        entry.refresh_from_db()
        self.assertEqual((entry.seed_type, entry.version), ('open_pollinated', original_version))

    def test_proposals_validate_existing_entry_and_keep_identity_fields_out(self):
        _user, session = self._new_account_client()
        general = self._entry()
        variety = self._entry(variety='Sacher', germination_days_min=10, germination_days_max=20)
        for explicit in (False, True):
            for entry, changes, error in (
                (general, {'seed_type': 'f1_hybrid'}, 'seed_type'),
                (variety, {'seed_type': 'f1_hybrid', 'variety': 'Renamed'}, 'Unsupported proposal'),
                (variety, {'germination_days_max': 5}, 'germination_days_max'),
            ):
                with self.subTest(explicit=explicit, changes=changes):
                    rejected = self._submit_proposal(session, entry, changes, explicit=explicit)
                    self.assertEqual(rejected.status_code, 400, rejected.data)
                    self.assertIn(error, str(rejected.data['proposed_data']))
            anonymous = self._submit_proposal(
                APIClient(), variety, {'seed_type': 'f1_hybrid'}, explicit=explicit,
            )
            self.assertEqual(anonymous.status_code, status.HTTP_403_FORBIDDEN, anonymous.data)
            self.assertEqual(anonymous.data['detail'].code, 'not_authenticated')
        self.assertFalse(PublicCropChangeProposal.objects.exists())

    def test_proposal_paths_preserve_the_request_language_for_a_legacy_companion_note(self):
        _user, session = self._new_account_client()
        neighbour = CropSpecies.objects.create(name='Synthetic companion')
        for explicit, expected_status in ((False, 202), (True, 201)):
            with self.subTest(explicit=explicit):
                entry = self._entry(variety=f'Note {explicit}')
                response = self._submit_proposal(session, entry, {'companions': [{
                    'species': neighbour.pk, 'kind': 'good', 'reason': 'other',
                    'note': 'Observation du jardin',
                }]}, explicit=explicit, HTTP_ACCEPT_LANGUAGE='fr')
                self.assertEqual(response.status_code, expected_status, response.data)
                note = entry.change_proposals.get().proposed_data['companions'][0]
                self.assertEqual(note['note_language_code'], 'fr')

    def test_variety_payload_carries_the_seed_type(self):
        self.assertEqual(build_public_crop_payload(self.sorte)['seed_type'], 'f1_hybrid')

    def test_species_level_payload_never_carries_the_seed_type(self):
        payload = build_public_crop_payload(self.sorte, public_variety='')

        self.assertEqual(payload['seed_type'], '')

    def test_auto_created_species_entry_stays_blank(self):
        ensure_general_public_crop(
            crop_species=self.species, crop=self.sorte, original_language_code='de', user=self.user,
        )

        self.assertEqual(find_general_public_crop(self.species).seed_type, '')

    def test_sorte_on_a_species_level_entry_shows_no_seed_type_diff(self):
        sorte = self._linked_to(self._entry())

        changed_fields = {change[0] for change in public_crop_update_changes(sorte)}
        self.assertTrue({'seed_type', 'variety'}.isdisjoint(changed_fields))
        preview = self.client.get(
            f'/openfarmplanner/api/crops/{sorte.id}/public-sync/',
            {'public_crop_id': sorte.source_public_crop_id},
        )
        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        self.assertNotIn('seed_type', {change['field'] for change in preview.data['changes']})

    def test_seed_type_cannot_be_pushed_to_a_species_level_entry(self):
        sorte = self._linked_to(self._entry())

        response = self.client.post(
            f'/openfarmplanner/api/crops/{sorte.id}/public-sync/',
            {'public_crop_id': sorte.source_public_crop_id, 'push_fields': ['seed_type']},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(sorte.source_public_crop.seed_type, '')

    def test_update_from_a_species_level_entry_keeps_the_sorte_seed_type(self):
        entry = self._entry()
        sorte = self._linked_to(entry)

        response = self.client.post(f'/openfarmplanner/api/public-crops/{entry.pk}/import/', {
            'mode': 'update', 'base_version': entry.version,
            'expected_project_id': self.project.pk,
        }, format='json')

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['operation'], 'updated')
        sorte.refresh_from_db()
        self.assertEqual(sorte.seed_type, 'f1_hybrid')
        self.assertEqual(sorte.variety, 'Sacher')

    def test_legacy_general_seed_type_is_ignored_on_import_and_can_be_cleared_audited(self):
        entry = self._entry(seed_type='f1_hybrid')
        before = ensure_public_crop_revision(entry)
        url = f'/openfarmplanner/api/public-crops/{entry.pk}/'

        imported = self.client.post(f'{url}import/', {}, format='json')

        self.assertEqual(imported.status_code, 201, imported.data)
        self.assertEqual(imported.data['crop']['seed_type'], '')
        entry.refresh_from_db()
        self.assertEqual((entry.seed_type, entry.version), ('f1_hybrid', before.version))

        repaired = self.client.patch(url, {'seed_type': ''}, format='json')

        self.assertEqual(repaired.status_code, 200, repaired.data)
        entry.refresh_from_db()
        self.assertEqual((entry.seed_type, entry.version), ('', before.version + 1))
        before.refresh_from_db()
        self.assertEqual(before.snapshot['seed_type'], 'f1_hybrid')

    def test_variety_entry_difference_is_a_normal_update(self):
        entry = self._entry(variety='Sacher', seed_type='open_pollinated')
        sorte = self._linked_to(entry)

        self.assertIn(
            ('seed_type', 'f1_hybrid', 'open_pollinated'),
            public_crop_update_changes(sorte),
        )

    def test_unknown_seed_type_cannot_overwrite_the_library_value(self):
        entry = self._entry(variety='Sacher', seed_type='f1_hybrid')
        sorte = self._linked_to(entry, seed_type='')

        response = self.client.post(
            f'/openfarmplanner/api/crops/{sorte.id}/public-sync/',
            {'public_crop_id': entry.id, 'push_fields': ['seed_type']},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        entry.refresh_from_db()
        self.assertEqual(entry.seed_type, 'f1_hybrid')

    def test_restoring_a_revision_from_before_the_field_blanks_it(self):
        entry = self._entry(variety='Sacher', seed_type='f1_hybrid', version=2)
        current = build_public_crop_snapshot(entry)
        older = {field: value for field, value in current.items() if field != 'seed_type'}
        PublicCropRevision.objects.create(
            public_crop=entry, version=1, action=PublicCropRevision.ACTION_CREATED, snapshot=older,
        )
        PublicCropRevision.objects.create(
            public_crop=entry, version=2, action=PublicCropRevision.ACTION_UPDATED,
            snapshot=current,
        )

        restored = restore_public_crop_version(public_crop=entry, user=self.user, version=1)

        self.assertEqual(restored.seed_type, '')

    def test_direct_edit_rejects_seed_type_on_a_species_level_entry(self):
        self.user.is_staff = True
        self.user.save(update_fields=['is_staff'])
        entry = self._entry()

        response = self.client.patch(
            f'/openfarmplanner/api/public-crops/{entry.id}/',
            {'seed_type': 'f1_hybrid', 'base_version': entry.version},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('seed_type', response.data)


class PublicCropUnlinkApiTest(DRFAPITestCase):
    """`unlink-public-crop`: removes the sync link to a foreign entry only."""

    def setUp(self):
        self.user = User.objects.create_user(
            username='unlink-user', email='unlink@example.com', password='testpass',
            is_active=True,
        )
        self.other_user = User.objects.create_user(
            username='unlink-other', email='unlink-other@example.com', password='testpass',
            is_active=True,
        )
        self.project = Project.objects.create(name='Unlink Project', slug='unlink-project')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        grant_established_trust(self.user)
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        self.species = CropSpecies.objects.create(name='Leek')
        self.entry = PublicCrop.objects.create(
            name='Lauch',
            variety='',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species,
            created_by=self.other_user,
            growth_duration_days=120,
            notes='Public notes',
        )
        self.kultur = Crop.objects.create(
            name='Lauch', variety='', growth_duration_days=100, notes='Mine', project=self.project,
        )
        self.client.post(
            f'/openfarmplanner/api/crops/{self.kultur.id}/link-public-crop/',
            {'public_crop_id': self.entry.id, 'pull_fields': []},
            format='json',
        )
        self.kultur.refresh_from_db()

    def _unlink(self, crop):
        return self.client.post(f'/openfarmplanner/api/crops/{crop.id}/unlink-public-crop/')

    def test_unlink_clears_only_the_sync_state(self):
        self.assertEqual(self.kultur.derived_from_public_crop_id, self.entry.id)
        Crop.objects.filter(pk=self.kultur.pk).update(rejected_public_version=3)
        entry_version = self.entry.version
        crop_revisions = EntityRevision.objects.filter(entity_type='crop', object_id=self.kultur.id)
        revisions_before = crop_revisions.count()

        response = self._unlink(self.kultur)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.kultur.refresh_from_db()
        self.assertIsNone(self.kultur.source_public_crop_id)
        self.assertIsNone(self.kultur.source_public_version)
        self.assertIsNone(self.kultur.rejected_public_version)
        # Provenance, values and origin stay.
        self.assertEqual(self.kultur.derived_from_public_crop_id, self.entry.id)
        self.assertEqual(self.kultur.origin_type, Crop.ORIGIN_IMPORTED)
        self.assertEqual(self.kultur.growth_duration_days, 100)
        self.assertEqual(self.kultur.notes, 'Mine')
        self.assertEqual(self.kultur.crop_species_id, self.species.id)
        # Nothing in the library changes.
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.version, entry_version)
        # A normal crop revision records the unlink.
        revisions = EntityRevision.objects.filter(entity_type='crop', object_id=self.kultur.id)
        self.assertEqual(revisions.count(), revisions_before + 1)
        self.assertIn('source_public_crop_id', revisions.order_by('-id').first().changed_fields)
        # The crop now reads as "not linked".
        self.assertIsNone(response.data['source_public_crop'])
        self.assertIsNone(response.data['owned_public_crop_id'])
        self.assertFalse(response.data['public_update_available'])

    def test_unlink_keeps_notes_language_honest_for_later_edits(self):
        pristine = Crop.objects.create(
            name='Sellerie', variety='', notes='Public notes', project=self.project,
        )
        entry = PublicCrop.objects.create(
            name='Sellerie', variety='', status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.other_user, notes='Public notes', original_language_code='en',
        )
        self.client.post(
            f'/openfarmplanner/api/crops/{pristine.id}/link-public-crop/',
            {'public_crop_id': entry.id, 'pull_fields': []},
            format='json',
        )
        edited_before = self.client.patch(
            f'/openfarmplanner/api/crops/{self.kultur.id}/',
            {'notes': 'Eigene Notizen'},
            format='json',
        )
        self.assertEqual(edited_before.status_code, status.HTTP_200_OK)

        self._unlink(self.kultur)
        response = self._unlink(pristine)

        # Untouched library notes keep the library's language after an unlink ...
        self.assertEqual(response.data['description_language_code'], 'en')
        # ... a copy edited before the unlink stays marked as the user's own ...
        kultur = self.client.get(f'/openfarmplanner/api/crops/{self.kultur.id}/')
        self.assertIsNone(kultur.data['description_language_code'])
        # ... and so does one edited after it.
        edited_after = self.client.patch(
            f'/openfarmplanner/api/crops/{pristine.id}/',
            {'notes': 'Eigene Notizen'},
            format='json',
        )
        self.assertIsNone(edited_after.data['description_language_code'])

    def test_unlink_can_be_restored_from_history(self):
        linked_revision = (
            EntityRevision.objects.filter(entity_type='crop', object_id=self.kultur.id)
            .order_by('-id').first()
        )
        self._unlink(self.kultur)

        response = self.client.post(
            f'/openfarmplanner/api/crops/{self.kultur.id}/restore/',
            {'history_id': linked_revision.id},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.source_public_crop_id, self.entry.id)

    def test_unlink_leaves_linked_sorten_alone(self):
        variety_entry = PublicCrop.objects.create(
            name='Lauch', variety='Blauwgroene', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species, created_by=self.other_user,
        )
        sorte = Crop.objects.create(
            name='Lauch', variety='Blauwgroene', crop_species=self.species, project=self.project,
        )
        self.client.post(
            f'/openfarmplanner/api/crops/{sorte.id}/link-public-crop/',
            {'public_crop_id': variety_entry.id, 'pull_fields': []},
            format='json',
        )

        self._unlink(self.kultur)

        sorte.refresh_from_db()
        self.assertEqual(sorte.source_public_crop_id, variety_entry.id)
        self.assertEqual(get_general_crop(sorte), self.kultur)

    def test_unlink_rejects_a_crop_that_is_not_linked(self):
        local = Crop.objects.create(name='Sellerie', variety='', project=self.project)

        response = self._unlink(local)

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'crop_not_linked')

    def test_unlink_rejects_a_link_to_the_users_own_entry(self):
        own_entry = PublicCrop.objects.create(
            name='Zwiebel', variety='', status=PublicCrop.STATUS_PUBLISHED, created_by=self.user,
        )
        own = Crop.objects.create(
            name='Zwiebel', variety='', project=self.project, source_public_crop=own_entry,
        )

        response = self._unlink(own)

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'crop_link_owned')
        own.refresh_from_db()
        self.assertEqual(own.source_public_crop_id, own_entry.id)

    def test_relinking_after_unlink_is_possible(self):
        self._unlink(self.kultur)

        response = self.client.post(
            f'/openfarmplanner/api/crops/{self.kultur.id}/link-public-crop/',
            {'public_crop_id': self.entry.id, 'pull_fields': [GROWTH_FIELD]},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.source_public_crop_id, self.entry.id)
        self.assertEqual(self.kultur.growth_duration_days, 120)

    def test_sync_ignores_the_variety_of_a_sorte_linked_to_a_general_entry(self):
        # A `publish_as_general` publish links a Sorte to the species-level
        # entry. The variety difference is granularity, not an edit: offering
        # it would either blank the Sorte's name (pull) or turn the general
        # entry into a variety entry (push by its publisher).
        own_general_entry = PublicCrop.objects.create(
            name='Spinat',
            variety='',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species,
            created_by=self.user,
            growth_duration_days=40,
        )
        sorte = Crop.objects.create(
            name='Spinat', variety='Matador', crop_species=self.species,
            growth_duration_days=40, project=self.project,
        )
        self.client.post(
            f'/openfarmplanner/api/crops/{sorte.id}/link-public-crop/',
            {'public_crop_id': own_general_entry.id, 'pull_fields': []},
            format='json',
        )

        preview = self.client.get(
            f'/openfarmplanner/api/crops/{sorte.id}/public-sync/',
            {'public_crop_id': own_general_entry.id},
        )
        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        self.assertNotIn('variety', {change['field'] for change in preview.data['changes']})

        response = self.client.post(
            f'/openfarmplanner/api/crops/{sorte.id}/public-sync/',
            {'public_crop_id': own_general_entry.id, 'push_fields': ['variety']},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        own_general_entry.refresh_from_db()
        self.assertEqual(own_general_entry.variety, '')
        sorte.refresh_from_db()
        self.assertEqual(sorte.variety, 'Matador')
        self.assertFalse(sorte.is_modified_from_source)


class PublicCropUnpublishedLinkReproTest(DRFAPITestCase):
    """Reproductions of the linked-entry-no-longer-published bugs.

    A crop keeps its library link when the entry is withdrawn or removed
    (removal is restorable). The crop serializer must then describe that link
    itself — the detail page must not need the public endpoint, which answers
    404 for non-published entries — and "Verknüpfung aufheben" must be
    offered exactly when the endpoint accepts it.
    """

    def setUp(self):
        self.user = User.objects.create_user(
            username='repro-user', email='repro@example.com', password='testpass', is_active=True,
        )
        self.project = Project.objects.create(name='Repro Project', slug='repro-project')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        grant_established_trust(self.user)
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        self.species = CropSpecies.objects.create(name='Repro Leek')
        self.entry = PublicCrop.objects.create(
            name='Lauch', variety='', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species, created_by=self.user, growth_duration_days=120,
        )
        self.crop = Crop.objects.create(
            name='Lauch', variety='', growth_duration_days=120, project=self.project,
            crop_species=self.species, source_public_crop=self.entry, source_public_version=1,
        )

    def _crop_data(self):
        return self.client.get(f'/openfarmplanner/api/crops/{self.crop.id}/').data

    def test_linked_entry_name_and_status_come_with_the_crop(self):
        PublicCrop.objects.filter(pk=self.entry.pk).update(status=PublicCrop.STATUS_REMOVED)

        data = self._crop_data()

        self.assertEqual(data['source_public_crop_status'], 'removed')
        self.assertEqual(data['source_public_crop_title'], 'Repro Leek')

    def test_own_withdrawn_entry_can_be_unlinked(self):
        PublicCrop.objects.filter(pk=self.entry.pk).update(status=PublicCrop.STATUS_WITHDRAWN)

        self.assertTrue(self._crop_data()['can_unlink_public_crop'])
        response = self.client.post(
            f'/openfarmplanner/api/crops/{self.crop.id}/unlink-public-crop/',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.crop.refresh_from_db()
        self.assertIsNone(self.crop.source_public_crop_id)

    def test_sync_preview_answers_hidden_and_missing_entries_alike(self):
        hidden = [
            PublicCrop.objects.create(
                name='Lauch', variety=f'Hidden {entry_status}', status=entry_status,
                crop_species=self.species, created_by=self.user,
            )
            for entry_status in (
                PublicCrop.STATUS_DRAFT,
                PublicCrop.STATUS_WITHDRAWN,
                PublicCrop.STATUS_REMOVED,
            )
        ]
        url = f'/openfarmplanner/api/crops/{self.crop.id}/public-sync/'
        missing = self.client.get(url, {'public_crop_id': hidden[-1].id + 1000})

        self.assertEqual(missing.status_code, status.HTTP_404_NOT_FOUND)
        for entry in hidden:
            with self.subTest(entry_status=entry.status):
                response = self.client.get(url, {'public_crop_id': entry.id})

                self.assertEqual(response.status_code, missing.status_code)
                self.assertEqual(response.json(), missing.json())


class PublicCropAnonymousPseudonymTest(DRFAPITestCase):
    """Authors without a public name get a per-topic / per-entry number."""

    def setUp(self):
        self.starter = User.objects.create_user(username='starter', email='starter@example.com', password='pw')
        self.second = User.objects.create_user(username='second', email='second@example.com', password='pw')
        self.named = User.objects.create_user(username='named', email='named@example.com', password='pw')
        self.third = User.objects.create_user(username='third', email='third@example.com', password='pw')
        PublicProfile.objects.create(user=self.named, public_display_name='Grüner Hof')
        self.public_crop = PublicCrop.objects.create(
            name='Tomato', variety='Roma', status='published', created_by=self.starter,
        )
        self.topic = self._topic_with_comments(
            [self.starter, self.second, self.named, self.starter, self.third],
        )

    def _topic_with_comments(self, authors: list) -> PublicCropDiscussionTopic:
        topic = PublicCropDiscussionTopic.objects.create(
            public_crop=self.public_crop, title='Spacing', created_by=authors[0],
        )
        for index, author in enumerate(authors):
            PublicCropDiscussionComment.objects.create(topic=topic, body=f'Comment {index}', created_by=author)
        return topic

    def _comments_url(self, topic: PublicCropDiscussionTopic) -> str:
        return f'/openfarmplanner/api/public-crops/{self.public_crop.id}/discussion-topics/{topic.id}/comments/'

    def _get_comments(self, topic: PublicCropDiscussionTopic) -> list[dict]:
        response = self.client.get(self._comments_url(topic))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        return response.data

    def test_numbers_follow_first_comment_order_and_skip_named_authors(self):
        comments = self._get_comments(self.topic)

        self.assertEqual([c['created_by_anonymous_number'] for c in comments], [1, 2, None, 1, 3])
        self.assertEqual(comments[2]['created_by_label'], 'Grüner Hof')
        self.assertEqual(comments[0]['created_by_label'], '')

    def test_deleted_comments_keep_their_number_slot(self):
        second_comment = self.topic.comments.get(created_by=self.second)
        second_comment.body = ''
        second_comment.deleted_at = timezone.now()
        second_comment.deleted_by = self.second
        second_comment.save()

        comments = self._get_comments(self.topic)

        self.assertEqual(comments[1]['created_by_anonymous_number'], 2)
        self.assertEqual(comments[4]['created_by_anonymous_number'], 3)

    def test_numbers_are_independent_per_topic(self):
        other_topic = self._topic_with_comments([self.third, self.starter])

        comments = self._get_comments(other_topic)

        self.assertEqual([c['created_by_anonymous_number'] for c in comments], [1, 2])

    def test_topic_list_gives_starter_number_one_or_null_when_named(self):
        named_topic = self._topic_with_comments([self.named, self.second])

        response = self.client.get(f'/openfarmplanner/api/public-crops/{self.public_crop.id}/discussion-topics/')

        numbers = {topic['id']: topic['created_by_anonymous_number'] for topic in response.data}
        self.assertEqual(numbers, {self.topic.id: 1, named_topic.id: None})

    def test_is_own_and_is_topic_starter(self):
        self.client.force_authenticate(self.second)

        comments = self._get_comments(self.topic)

        self.assertEqual([c['is_own'] for c in comments], [False, True, False, False, False])
        self.assertEqual([c['is_topic_starter'] for c in comments], [True, False, False, True, False])

    def test_is_own_is_false_for_anonymous_visitors(self):
        comments = self._get_comments(self.topic)

        self.assertFalse(any(c['is_own'] for c in comments))

    def test_new_reply_gets_the_authors_existing_number(self):
        self.client.force_authenticate(self.second)

        response = self.client.post(self._comments_url(self.topic), {'body': 'Again'}, format='json')

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(response.data['created_by_anonymous_number'], 2)
        self.assertTrue(response.data['is_own'])
        self.assertFalse(response.data['is_topic_starter'])

    def test_comment_list_query_count_is_constant_in_participant_count(self):
        def count_queries(topic: PublicCropDiscussionTopic) -> int:
            with CaptureQueriesContext(connection) as context:
                self._get_comments(topic)
            return len(context.captured_queries)

        small_topic = self._topic_with_comments([self.starter, self.second])
        extra_users = [
            User.objects.create_user(username=f'extra-{index}', email=f'extra-{index}@example.com', password='pw')
            for index in range(5)
        ]
        large_topic = self._topic_with_comments([self.starter, self.second, self.named, *extra_users])

        self.assertEqual(count_queries(small_topic), count_queries(large_topic))
        # Public crop + translations, topic with starter, comments with
        # authors; the rest is the test transaction's savepoint pair.
        with self.assertNumQueries(6):
            self._get_comments(large_topic)

    def test_versions_number_authors_per_entry_in_first_revision_order(self):
        self.client.force_authenticate(self.third)
        for version, author in enumerate([self.starter, self.named, self.second, self.starter], start=1):
            PublicCropRevision.objects.create(
                public_crop=self.public_crop, version=version, action='updated', snapshot={}, created_by=author,
            )
        other_crop = PublicCrop.objects.create(
            name='Bean', variety='Neckargold', status='published', created_by=self.named,
        )
        PublicCropRevision.objects.create(
            public_crop=other_crop, version=1, action='created', snapshot={}, created_by=self.second,
        )

        response = self.client.get(f'/openfarmplanner/api/public-crops/{self.public_crop.id}/versions/')
        other_response = self.client.get(f'/openfarmplanner/api/public-crops/{other_crop.id}/versions/')

        numbers = {revision['version']: revision['created_by_anonymous_number'] for revision in response.data}
        self.assertEqual(numbers, {1: 1, 2: None, 3: 2, 4: 1})
        self.assertEqual(other_response.data[0]['created_by_anonymous_number'], 1)

    def test_versions_query_count_is_constant_in_revision_count(self):
        self.client.force_authenticate(self.third)
        def count_queries() -> int:
            with CaptureQueriesContext(connection) as context:
                response = self.client.get(f'/openfarmplanner/api/public-crops/{self.public_crop.id}/versions/')
            self.assertEqual(response.status_code, status.HTTP_200_OK)
            return len(context.captured_queries)

        authors = [self.starter, self.second, self.named, self.third]
        PublicCropRevision.objects.create(
            public_crop=self.public_crop, version=1, action='created', snapshot={}, created_by=self.starter,
        )
        baseline = count_queries()
        for version, author in enumerate(authors, start=2):
            PublicCropRevision.objects.create(
                public_crop=self.public_crop, version=version, action='updated', snapshot={}, created_by=author,
            )

        self.assertEqual(count_queries(), baseline)


class LibraryPinnedFieldsApiTest(DRFAPITestCase):
    """Locally pinned fields (`Crop.library_pinned_fields`) of a linked crop.

    A pinned field keeps the crop's value on purpose: it drops out of every
    library diff, is never pulled or pushed, and only the sync, the pull dialog,
    clearing the field or an unlink release it.
    """

    CULTIVATION = {'cultivation_types': ['pre_cultivation'], 'cultivation_type': 'pre_cultivation'}

    def setUp(self):
        self.user = User.objects.create_user(
            username='pin-user', email='pin@example.com', password='testpass', is_active=True,
        )
        self.other_user = User.objects.create_user(
            username='pin-other', email='pin-other@example.com', password='testpass',
            is_active=True,
        )
        self.project = Project.objects.create(name='Pin Project', slug='pin-project')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        grant_established_trust(self.user)
        record_acceptance(self.user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        self.species = CropSpecies.objects.create(name='Chard')
        self.entry = PublicCrop.objects.create(
            name='Mangold',
            variety='',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species,
            created_by=self.other_user,
            growth_duration_days=60,
            harvest_duration_days=30,
            expected_yield=Decimal('2.50'),
            notes='Public notes',
            **self.CULTIVATION,
        )
        ensure_public_crop_revision(self.entry)
        self.kultur = Crop.objects.create(
            name='Mangold',
            variety='',
            growth_duration_days=60,
            harvest_duration_days=30,
            expected_yield=Decimal('2.50'),
            notes='Public notes',
            project=self.project,
            **self.CULTIVATION,
        )
        response = self.client.post(
            f'/openfarmplanner/api/crops/{self.kultur.id}/link-public-crop/',
            {'public_crop_id': self.entry.id, 'pull_fields': []},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.kultur.refresh_from_db()

    def _crop_url(self, crop, suffix=''):
        return f'/openfarmplanner/api/crops/{crop.id}/{suffix}'

    def _patch(self, crop, data):
        return self.client.patch(self._crop_url(crop), data, format='json')

    def _get(self, crop):
        return self.client.get(self._crop_url(crop))

    def _pin(self, crop, fields):
        response = self._patch(crop, {'library_pinned_fields': fields})
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        crop.refresh_from_db()
        return response

    def _sync(self, crop, *, pull_fields=(), push_fields=(), pin_fields=()):
        self.entry.refresh_from_db()
        return self.client.post(
            self._crop_url(crop, 'public-sync/'),
            {
                'public_crop_id': self.entry.id,
                'pull_fields': list(pull_fields),
                'push_fields': list(push_fields),
                'pin_fields': list(pin_fields),
                'base_version': self.entry.version,
            },
            format='json',
        )

    def _library_edit(self, **data):
        self.entry.refresh_from_db()
        self.entry = update_public_crop_directly(
            public_crop=self.entry, user=self.other_user, data=data,
        )

    # --- validation ---------------------------------------------------------

    def test_site_light_accepts_legacy_input_and_keeps_multi_value_pins_and_history(self) -> None:
        self._library_edit(light_requirement='full_sun')
        legacy_version = self.entry.version
        legacy = self.entry.revisions.get(version=legacy_version)
        legacy.snapshot['light_requirement'] = 'full_sun'
        legacy.save(update_fields=['snapshot'])
        response = self._patch(self.kultur, {'light_requirement': 'full_sun'})
        self.assertEqual(response.data['light_requirement'], ['full_sun'])
        invalid = self._patch(self.kultur, {'light_requirement': ['sunny']})
        self.assertEqual(invalid.status_code, 400)

        self._library_edit(light_requirement=['shade', 'partial_shade'])
        response = self._sync(self.kultur, pull_fields=['light_requirement'])
        self.assertEqual(response.status_code, 200, response.data)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.light_requirement, ['partial_shade', 'shade'])
        self._pin(self.kultur, ['light_requirement'])

        self.entry = restore_public_crop_version(
            public_crop=self.entry, user=self.other_user, version=legacy_version,
        )
        self.assertEqual(self.entry.light_requirement, ['full_sun'])
        change = self._sync_preview(self.kultur)['light_requirement']
        self.assertTrue(change['pinned'])
        self.assertEqual(change['local_value'], ['partial_shade', 'shade'])
        self.assertEqual(change['public_value'], ['full_sun'])

    def test_germination_fields_import_sync_diff_and_local_pins(self) -> None:
        self._library_edit(
            germination_temperature_optimal_min_c=18,
            germination_temperature_optimal_max_c=25,
            germination_temperature_min_c=8,
            germination_days_min=7, germination_days_max=14,
            germination_types=['cold', 'light'], germination_pretreatment='Chill four weeks.',
            germination_temperature_requirement='cold_stratification', germination_light_requirement='light',
            stratification_days_min=14, stratification_days_max=28,
            stratification_temperature_min_c=-5, stratification_temperature_max_c=5,
        )
        fields = [
            'germination_temperature_optimal_min_c', 'germination_temperature_optimal_max_c',
            'germination_temperature_min_c', 'germination_days_min', 'germination_days_max',
            'germination_types', 'germination_pretreatment',
            'germination_temperature_requirement', 'germination_light_requirement',
            'stratification_days_min', 'stratification_days_max',
            'stratification_temperature_min_c', 'stratification_temperature_max_c',
        ]
        changes = self._sync_preview(self.kultur)
        self.assertTrue((set(fields) - {'germination_types'}).issubset(changes))
        self.assertNotIn('germination_types', changes)
        response = self._sync(self.kultur, pull_fields=fields)
        self.assertEqual(response.status_code, 200, response.data)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.germination_types, ['cold', 'light'])
        self.assertEqual(self.kultur.germination_days_max, 14)
        self._pin(self.kultur, ['germination_days_max'])
        self._library_edit(germination_days_max=21)
        self.assertTrue(self._sync_preview(self.kultur)['germination_days_max']['pinned'])
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.germination_days_max, 14)
        from farm.services.public_crops import import_public_crop_into_project

        import_project = Project.objects.create(
            name='Fresh germination import', slug='germination-import',
        )
        imported, _outcome = import_public_crop_into_project(
            public_crop=self.entry, project=import_project,
        )
        self.assertEqual(imported.germination_days_max, 21)
        self.assertEqual(imported.germination_pretreatment, 'Chill four weeks.')
        self.assertEqual(imported.germination_temperature_min_c, 8)
        self.assertEqual(imported.germination_temperature_requirement, 'cold_stratification')
        self.assertEqual(imported.germination_light_requirement, 'light')
        self.assertEqual(imported.stratification_days_min, 14)
        self.assertEqual(imported.stratification_days_max, 28)
        self.assertEqual(imported.stratification_temperature_min_c, -5)
        self.assertEqual(imported.stratification_temperature_max_c, 5)

    def test_specific_properties_pin_preserves_own_values_until_explicit_pull(self) -> None:
        from farm.services.public_crops import _apply_public_crop_update, build_public_crop_payload

        species = CropSpecies.objects.create(
            name='Pinned property species', specific_property_profile='solanum_tuberosum',
        )
        for record in (self.kultur, self.entry):
            record.crop_species = species
            record.save(update_fields=['crop_species'])
        response = self._patch(self.kultur, {'specific_properties': {'cooking_type': 'waxy'}})
        self.assertEqual(response.status_code, 200, response.data)
        self._pin(self.kultur, ['specific_properties'])
        self._library_edit(specific_properties={'cooking_type': 'floury', 'maturity_group': 'late'})
        self.kultur.refresh_from_db()
        self.entry.refresh_from_db()
        self.assertNotIn('specific_properties', build_public_crop_payload(self.kultur))
        _apply_public_crop_update(crop=self.kultur, public_crop=self.entry)
        self.assertEqual(self.kultur.specific_properties, {'cooking_type': 'waxy'})
        _apply_public_crop_update(crop=self.kultur, public_crop=self.entry, unpin_fields=['specific_properties'])
        self.assertEqual(self.kultur.specific_properties, {'cooking_type': 'floury', 'maturity_group': 'late'})
        self.kultur.specific_properties['cooking_type'] = 'mostly_waxy'
        self.assertEqual(self.entry.specific_properties['cooking_type'], 'floury')

    def test_a_requirement_pin_cannot_be_overwritten_or_shared_through_the_legacy_list(self) -> None:
        from farm.services.public_crops import _apply_public_crop_update, build_public_crop_payload

        response = self._patch(self.kultur, {
            'germination_temperature_requirement': 'cold_stratification',
            'germination_light_requirement': 'light',
        })
        self.assertEqual(response.status_code, 200, response.data)
        self._pin(self.kultur, ['germination_temperature_requirement'])
        self._library_edit(germination_temperature_requirement='frost_treatment', germination_light_requirement='dark')
        self.kultur.refresh_from_db()
        payload = build_public_crop_payload(self.kultur)
        self.assertNotIn('germination_temperature_requirement', payload)
        self.assertNotIn('germination_types', payload)
        self.assertEqual(payload['germination_light_requirement'], 'light')
        self.entry.refresh_from_db()
        _apply_public_crop_update(crop=self.kultur, public_crop=self.entry)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.germination_temperature_requirement, 'cold_stratification')
        self.assertEqual(self.kultur.germination_light_requirement, 'dark')
        self.assertEqual(set(self.kultur.germination_types), {'cold', 'dark'})

    def test_pinning_is_stored_and_recorded_in_the_history(self):
        revisions = EntityRevision.objects.filter(entity_type='crop', object_id=self.kultur.id)
        before = revisions.count()

        response = self._pin(self.kultur, [GROWTH_FIELD, GROWTH_FIELD])

        self.assertEqual(self.kultur.library_pinned_fields, [GROWTH_FIELD])
        self.assertEqual(response.data['library_pinned_fields'], [GROWTH_FIELD])
        self.assertEqual(response.data['library_pinned_values'], {GROWTH_FIELD: 60})
        self.assertIn(GROWTH_FIELD, response.data['library_pinnable_fields'])
        self.assertEqual(revisions.count(), before + 1)
        latest = revisions.order_by('-id').first()
        self.assertIn('library_pinned_fields', latest.changed_fields)
        self.assertEqual(latest.snapshot['library_pinned_fields'], [GROWTH_FIELD])

    def test_name_and_variety_can_never_be_pinned(self):
        for field in ('name', 'variety', 'display_color'):
            response = self._patch(self.kultur, {'library_pinned_fields': [field]})

            self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
            self.assertEqual(response.data['code'], 'library_pin_field_not_allowed')
            self.assertEqual(response.data['fields'], [field])

    def test_unknown_fields_are_rejected(self):
        response = self._patch(
            self.kultur, {'library_pinned_fields': ['sowing_calculation_safety_percent']},
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'library_pin_field_not_allowed')

    def test_species_invariant_fields_are_pinnable_on_the_kultur_only(self):
        Crop.objects.filter(pk=self.kultur.pk).update(nutrient_demand='high')
        self.kultur.refresh_from_db()
        self._pin(self.kultur, ['nutrient_demand'])
        self.assertEqual(self.kultur.library_pinned_fields, ['nutrient_demand'])

        variety_entry = PublicCrop.objects.create(
            name='Mangold', variety='Bright Lights', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species, created_by=self.other_user, growth_duration_days=55,
        )
        sorte = Crop.objects.create(
            name='Mangold', variety='Bright Lights', crop_species=self.species,
            growth_duration_days=55, project=self.project,
        )
        link_project_crop_to_public_reference(crop=sorte, public_crop=variety_entry, pull_fields=[])

        response = self._patch(sorte, {'library_pinned_fields': ['nutrient_demand']})

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'library_pin_field_not_allowed')
        self.assertNotIn('nutrient_demand', self._get(sorte).data['library_pinnable_fields'])

    def test_pinning_needs_a_library_link(self):
        crop = Crop.objects.create(
            name='Rucola', variety='', growth_duration_days=30, project=self.project,
        )

        response = self._patch(crop, {'library_pinned_fields': ['growth_duration_days']})

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'library_pin_requires_link')
        self.assertEqual(self._get(crop).data['library_pinnable_fields'], [])

    def test_a_field_without_a_value_cannot_be_pinned(self):
        response = self._patch(self.kultur, {'library_pinned_fields': ['row_spacing_m']})

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'library_pin_field_empty')

    def test_clearing_a_pinned_field_releases_the_pin(self):
        self._pin(self.kultur, ['expected_yield', 'growth_duration_pre_cultivation_days'])

        response = self._patch(self.kultur, {
            'expected_yield': None,
            'library_pinned_fields': ['expected_yield', 'growth_duration_pre_cultivation_days'],
        })

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.library_pinned_fields, [GROWTH_FIELD])

    # --- diffs and case resolution -------------------------------------------

    def test_editing_a_pinned_field_is_not_a_local_change(self):
        self._pin(self.kultur, ['growth_duration_pre_cultivation_days'])

        response = self._patch(self.kultur, {'growth_duration_pre_cultivation_days': 75})

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.kultur.refresh_from_db()
        self.assertFalse(self.kultur.is_modified_from_source)
        # Case 5 ("Aktuell"): nothing to pull, nothing to push.
        self.assertFalse(response.data['public_update_available'])
        self.assertEqual(response.data['public_publish_blocked_reason'], 'no_local_changes')
        self.assertEqual(public_crop_update_changes(self.kultur), [])
        self.assertEqual(response.data['library_pinned_values'], {GROWTH_FIELD: 60})

    def test_a_crop_differing_only_in_pinned_fields_is_up_to_date(self):
        Crop.objects.filter(pk=self.kultur.pk).update(
            growth_duration_pre_cultivation_days=75, is_modified_from_source=True,
        )
        self.kultur.refresh_from_db()
        # Unpinned, the difference is a local change to push (case 3/4).
        self.assertIsNone(self._get(self.kultur).data['public_publish_blocked_reason'])

        self._pin(self.kultur, ['growth_duration_days'])

        data = self._get(self.kultur).data
        self.assertFalse(data['public_update_available'])
        self.assertEqual(data['public_publish_blocked_reason'], 'no_local_changes')

    def test_a_library_change_of_only_a_pinned_field_offers_no_pull(self):
        self._pin(self.kultur, ['growth_duration_pre_cultivation_days'])

        self._library_edit(growth_duration_days=90)

        self.kultur.refresh_from_db()
        self.assertFalse(has_pending_public_crop_update(self.kultur))
        data = self._get(self.kultur).data
        self.assertFalse(data['public_update_available'])
        self.assertEqual(data['public_publish_blocked_reason'], 'no_local_changes')
        self.assertEqual(data['library_pinned_values'], {GROWTH_FIELD: 90})
        self.assertTrue(is_project_crop_up_to_date(self.kultur, self.entry))
        response = self.client.get(self._crop_url(self.kultur, 'public-update/'))
        self.assertEqual(response.data, {'available': False})

    def test_pull_never_overwrites_pinned_fields(self):
        self._pin(self.kultur, ['growth_duration_pre_cultivation_days'])
        self._library_edit(growth_duration_days=90, harvest_duration_days=40)

        preview = self.client.get(self._crop_url(self.kultur, 'public-update/')).data

        self.assertTrue(preview['available'])
        self.assertEqual(
            [change['field'] for change in preview['changes']], ['harvest_duration_days'],
        )
        self.assertEqual(preview['pinned_changes'], [{
            'field': 'growth_duration_pre_cultivation_days',
            'local_value': 60,
            'previous_public_value': 60,
            'public_value': 90,
        }])

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{self.entry.id}/import/',
            {'mode': 'update'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.growth_duration_days, 60)
        self.assertEqual(self.kultur.harvest_duration_days, 40)
        self.assertEqual(self.kultur.library_pinned_fields, [GROWTH_FIELD])
        self.assertEqual(self.kultur.source_public_version, self.entry.version)
        self.assertEqual(response.data['crop']['public_publish_blocked_reason'], 'no_local_changes')

    def test_pull_can_release_a_pin_and_take_the_new_value(self):
        self._pin(self.kultur, ['growth_duration_days', 'expected_yield'])
        self._library_edit(growth_duration_days=90, harvest_duration_days=40)

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{self.entry.id}/import/',
            {'mode': 'update', 'unpin_fields': ['growth_duration_days']},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.growth_duration_days, 90)
        self.assertEqual(self.kultur.library_pinned_fields, ['expected_yield'])
        latest = (
            EntityRevision.objects.filter(entity_type='crop', object_id=self.kultur.id)
            .order_by('-id').first()
        )
        self.assertIn('library_pinned_fields', latest.changed_fields)

    def test_pull_rejects_releasing_a_field_that_is_not_pinned(self):
        self._library_edit(harvest_duration_days=40)

        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{self.entry.id}/import/',
            {'mode': 'update', 'unpin_fields': ['growth_duration_days']},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'library_unpin_field_not_pinned')
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.harvest_duration_days, 30)

    def _pull(self, **data):
        return self.client.post(
            f'/openfarmplanner/api/public-crops/{self.entry.id}/import/',
            {'mode': 'update', **data},
            format='json',
        )

    def test_pull_marks_locally_changed_fields_as_keepable(self):
        self._patch(self.kultur, {'growth_duration_pre_cultivation_days': 75})
        self._library_edit(harvest_duration_days=40)

        preview = self.client.get(self._crop_url(self.kultur, 'public-update/')).data

        changes = {change['field']: change for change in preview['changes']}
        self.assertEqual(set(changes), {GROWTH_FIELD, 'harvest_duration_days'})
        self.assertTrue(changes['growth_duration_pre_cultivation_days']['locally_changed'])
        self.assertTrue(changes['growth_duration_pre_cultivation_days']['can_keep_local'])
        # Only the library changed this one: a plain update, which may be kept too.
        self.assertFalse(changes['harvest_duration_days']['locally_changed'])
        self.assertFalse(changes['harvest_duration_days']['can_keep_local'])
        for change in changes.values():
            self.assertTrue(change['pinnable'])
            self.assertIsNone(change['pin_blocked_reason'])

    def test_pull_field_changed_on_both_sides_is_keepable(self):
        self._patch(self.kultur, {'growth_duration_pre_cultivation_days': 75})
        self._library_edit(growth_duration_days=90)

        preview = self.client.get(self._crop_url(self.kultur, 'public-update/')).data

        self.assertEqual(preview['changes'], [{
            'field': 'growth_duration_pre_cultivation_days',
            'local_value': 75,
            'public_value': 90,
            'locally_changed': True,
            'can_keep_local': True,
            'pinnable': True,
            'pin_blocked_reason': None,
            'pull_blocked_reason': None,
            'not_accepted': False,
            'moderator_note': '',
        }])

    def test_pull_keep_local_pins_the_field_and_does_not_overwrite_it(self):
        self._patch(self.kultur, {'growth_duration_pre_cultivation_days': 75})
        self._library_edit(growth_duration_days=90, harvest_duration_days=40)
        revisions = EntityRevision.objects.filter(entity_type='crop', object_id=self.kultur.id)
        before = revisions.count()

        response = self._pull(pin_fields=[GROWTH_FIELD], base_version=self.entry.version)

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.growth_duration_days, 75)
        self.assertEqual(self.kultur.harvest_duration_days, 40)
        self.assertEqual(self.kultur.library_pinned_fields, [GROWTH_FIELD])
        self.assertEqual(self.kultur.source_public_version, self.entry.version)
        self.assertFalse(self.kultur.is_modified_from_source)
        self.assertEqual(
            response.data['crop']['library_pinned_values'], {GROWTH_FIELD: 90},
        )
        self.assertEqual(response.data['crop']['public_publish_blocked_reason'], 'no_local_changes')
        self.assertEqual(revisions.count(), before + 1)
        self.assertIn('library_pinned_fields', revisions.order_by('-id').first().changed_fields)

    def test_pull_without_keep_local_overwrites_the_local_change(self):
        self._patch(self.kultur, {'growth_duration_days': 75})
        self._library_edit(harvest_duration_days=40)

        response = self._pull(base_version=self.entry.version)

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.growth_duration_days, 60)
        self.assertEqual(self.kultur.library_pinned_fields, [])

    def test_pull_keep_local_pins_a_field_only_the_library_changed(self):
        self._patch(self.kultur, {'growth_duration_days': 75})
        self._library_edit(harvest_duration_days=40)
        revisions = EntityRevision.objects.filter(entity_type='crop', object_id=self.kultur.id)
        before = revisions.count()

        response = self._pull(pin_fields=['harvest_duration_days'], base_version=self.entry.version)

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.kultur.refresh_from_db()
        # The pinned value stays, the other local change is overwritten as before.
        self.assertEqual(self.kultur.harvest_duration_days, 30)
        self.assertEqual(self.kultur.growth_duration_days, 60)
        self.assertEqual(self.kultur.library_pinned_fields, ['harvest_duration_days'])
        # The version counts as reviewed: no pending update is left.
        self.assertEqual(self.kultur.source_public_version, self.entry.version)
        self.assertFalse(has_pending_public_crop_update(self.kultur))
        preview = self.client.get(self._crop_url(self.kultur, 'public-update/'))
        self.assertEqual(preview.data, {'available': False})
        self.assertEqual(
            response.data['crop']['library_pinned_values'], {'harvest_duration_days': 40},
        )
        self.assertEqual(revisions.count(), before + 1)

    def test_pull_keeps_every_value_when_all_differing_fields_are_pinned(self):
        self._patch(self.kultur, {'growth_duration_pre_cultivation_days': 75})
        self._library_edit(harvest_duration_days=40)

        response = self._pull(
            pin_fields=['growth_duration_pre_cultivation_days', 'harvest_duration_days'],
            base_version=self.entry.version,
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.growth_duration_days, 75)
        self.assertEqual(self.kultur.harvest_duration_days, 30)
        self.assertEqual(
            self.kultur.library_pinned_fields, [GROWTH_FIELD, 'harvest_duration_days'],
        )
        self.assertEqual(self.kultur.source_public_version, self.entry.version)
        self.assertFalse(has_pending_public_crop_update(self.kultur))

    def test_pull_keep_local_rejects_a_field_outside_the_update(self):
        self._patch(self.kultur, {'growth_duration_days': 75})
        self._library_edit(harvest_duration_days=40)

        response = self._pull(pin_fields=['expected_yield'], base_version=self.entry.version)

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'library_pin_field_not_in_update')
        self.assertEqual(response.data['fields'], ['expected_yield'])
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.growth_duration_days, 75)
        self.assertEqual(self.kultur.harvest_duration_days, 30)
        self.assertEqual(self.kultur.library_pinned_fields, [])

    def test_pull_keep_local_rejects_an_already_pinned_field(self):
        self._pin(self.kultur, ['growth_duration_days'])
        self._library_edit(growth_duration_days=90, harvest_duration_days=40)

        response = self._pull(pin_fields=['growth_duration_days'], base_version=self.entry.version)

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'library_pin_field_not_in_update')

    def test_pull_keep_local_rejects_a_field_the_copy_has_no_value_for(self):
        Crop.objects.filter(pk=self.kultur.pk).update(harvest_duration_days=None)
        self._library_edit(harvest_duration_days=40)
        preview = self.client.get(self._crop_url(self.kultur, 'public-update/')).data
        change = {item['field']: item for item in preview['changes']}['harvest_duration_days']
        self.assertFalse(change['pinnable'])
        self.assertEqual(change['pin_blocked_reason'], 'empty')

        response = self._pull(pin_fields=['harvest_duration_days'], base_version=self.entry.version)

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'library_pin_field_empty')
        self.kultur.refresh_from_db()
        self.assertIsNone(self.kultur.harvest_duration_days)

    def test_pull_keep_local_rejects_pins_outside_an_update(self):
        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{self.entry.id}/import/',
            {'mode': 'auto', 'pin_fields': ['growth_duration_days']},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'library_pin_field_not_in_update')

    def test_pull_keeps_a_project_value_the_library_emptied(self):
        self._library_edit(harvest_duration_days=None)
        preview = self.client.get(self._crop_url(self.kultur, 'public-update/')).data
        change = {item['field']: item for item in preview['changes']}['harvest_duration_days']
        self.assertEqual((change['local_value'], change['public_value']), (30, None))
        self.assertTrue(change['pinnable'])

        response = self._pull(pin_fields=['harvest_duration_days'], base_version=self.entry.version)

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.harvest_duration_days, 30)
        self.assertEqual(self.kultur.library_pinned_fields, ['harvest_duration_days'])
        self.assertEqual(self.kultur.source_public_version, self.entry.version)

    def test_pull_takes_the_library_value_for_a_pinned_field_that_is_released(self):
        self._pin(self.kultur, ['growth_duration_days', 'harvest_duration_days'])
        self._library_edit(growth_duration_days=90, harvest_duration_days=40, notes='New notes')

        response = self._pull(
            unpin_fields=['growth_duration_days'], pin_fields=['notes'],
            base_version=self.entry.version,
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.growth_duration_days, 90)
        self.assertEqual(self.kultur.harvest_duration_days, 30)
        self.assertEqual(self.kultur.notes, 'Public notes')
        self.assertEqual(self.kultur.library_pinned_fields, ['harvest_duration_days', 'notes'])
        self.assertFalse(has_pending_public_crop_update(self.kultur))

    def _set_library_cultivation(self, types, single):
        self._library_edit(cultivation_types=types, cultivation_type=single)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.cultivation_types, types)
        preview = self.client.get(self._crop_url(self.kultur, 'public-update/')).data
        self.assertEqual(
            {change['field'] for change in preview['changes']},
            {'cultivation_types', 'cultivation_type'},
        )

    def test_pull_keeping_only_the_cultivation_list_keeps_the_single_type_with_it(self):
        self._set_library_cultivation(['direct_sowing'], 'direct_sowing')

        response = self._pull(pin_fields=['cultivation_types'], base_version=self.entry.version)

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.cultivation_types, ['pre_cultivation'])
        self.assertEqual(self.kultur.cultivation_type, 'pre_cultivation')
        self.assertEqual(
            self.kultur.library_pinned_fields, ['cultivation_type', 'cultivation_types'],
        )
        self.assertFalse(has_pending_public_crop_update(self.kultur))

    def test_pull_keeping_only_the_single_cultivation_type_follows_the_library_list(self):
        self._set_library_cultivation(['direct_sowing'], 'direct_sowing')

        response = self._pull(pin_fields=['cultivation_type'], base_version=self.entry.version)

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.cultivation_types, ['direct_sowing'])
        self.assertEqual(self.kultur.cultivation_type, 'direct_sowing')
        self.assertEqual(self.kultur.library_pinned_fields, [])
        self.assertFalse(has_pending_public_crop_update(self.kultur))

    def test_pull_keeping_the_single_cultivation_type_stays_when_the_library_list_has_it(self):
        self._set_library_cultivation(['direct_sowing', 'pre_cultivation'], 'direct_sowing')

        response = self._pull(pin_fields=['cultivation_type'], base_version=self.entry.version)

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.cultivation_types, ['direct_sowing', 'pre_cultivation'])
        self.assertEqual(self.kultur.cultivation_type, 'pre_cultivation')
        self.assertEqual(self.kultur.library_pinned_fields, ['cultivation_type'])

    def test_pull_keeping_both_cultivation_fields_or_none_stores_the_matching_values(self):
        self._set_library_cultivation(['direct_sowing'], 'direct_sowing')
        kept = self._pull(
            pin_fields=['cultivation_types', 'cultivation_type'], base_version=self.entry.version,
        )
        self.assertEqual(kept.status_code, status.HTTP_200_OK, kept.data)
        self.kultur.refresh_from_db()
        self.assertEqual(
            (self.kultur.cultivation_types, self.kultur.cultivation_type),
            (['pre_cultivation'], 'pre_cultivation'),
        )

        self._pin(self.kultur, [])
        self._library_edit(cultivation_types=['direct_sowing'], cultivation_type='direct_sowing')
        taken = self._pull(base_version=self.entry.version)
        self.assertEqual(taken.status_code, status.HTTP_200_OK, taken.data)
        self.kultur.refresh_from_db()
        self.assertEqual(
            (self.kultur.cultivation_types, self.kultur.cultivation_type),
            (['direct_sowing'], 'direct_sowing'),
        )

    def test_pull_keep_local_rejects_identity_fields(self):
        self._patch(self.kultur, {'growth_duration_days': 75})
        self._library_edit(harvest_duration_days=40)

        response = self._pull(pin_fields=['name'], base_version=self.entry.version)

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'library_pin_field_not_allowed')

    def test_pull_refuses_a_stale_dialog_and_changes_nothing(self):
        self._patch(self.kultur, {'growth_duration_days': 75})
        self._library_edit(harvest_duration_days=40)
        shown_version = self.entry.version
        self._library_edit(harvest_duration_days=50)

        response = self._pull(pin_fields=['growth_duration_days'], base_version=shown_version)

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'stale_public_crop_version')
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.growth_duration_days, 75)
        self.assertEqual(self.kultur.harvest_duration_days, 30)
        self.assertEqual(self.kultur.library_pinned_fields, [])

    def test_pull_rejects_malformed_pin_fields_and_base_version(self):
        self.assertEqual(
            self._pull(pin_fields='growth_duration_days').data['code'], 'invalid_pin_fields',
        )
        self.assertEqual(self._pull(base_version='3').data['code'], 'invalid_base_version')

    def test_local_change_in_an_unpinned_field_still_offers_the_push(self):
        self._pin(self.kultur, ['growth_duration_pre_cultivation_days'])
        self._patch(self.kultur, {'growth_duration_pre_cultivation_days': 75})

        response = self._patch(self.kultur, {'harvest_duration_days': 45})

        self.assertIsNone(response.data['public_publish_blocked_reason'])
        preview = self.client.get(
            self._crop_url(self.kultur, 'public-sync/'), {'public_crop_id': self.entry.id},
        ).data
        changes = {change['field']: change for change in preview['changes']}
        self.assertEqual(set(changes), {GROWTH_FIELD, 'harvest_duration_days'})
        self.assertTrue(changes['growth_duration_pre_cultivation_days']['pinned'])
        self.assertTrue(changes['growth_duration_pre_cultivation_days']['pinnable'])
        self.assertFalse(changes['harvest_duration_days']['pinned'])

    def test_sync_pins_fields_against_an_owned_but_unlinked_entry(self):
        # A general Kultur of another project reaches the user's own species
        # entry through the owner lookup, without a link. The sync links it,
        # so "Nur lokal" is offered there and the pin holds after the sync
        # (instead of failing with `library_pin_requires_link`).
        own_species = CropSpecies.objects.create(name='Carrot')
        own_entry = PublicCrop.objects.create(
            name='Karotte', variety='', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=own_species, created_by=self.user, growth_duration_days=90,
            **self.CULTIVATION,
        )
        ensure_public_crop_revision(own_entry)
        unlinked = Crop.objects.create(
            name='Karotte', variety='', crop_species=own_species, growth_duration_days=100,
            project=self.project, **self.CULTIVATION,
        )

        changes = self._sync_preview(unlinked, own_entry)

        self.assertTrue(changes['growth_duration_pre_cultivation_days']['pushable'])
        self.assertTrue(changes['growth_duration_pre_cultivation_days']['pinnable'])
        own_entry.refresh_from_db()
        response = self._sync_entry(unlinked, own_entry, pin_fields=[GROWTH_FIELD])
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        unlinked.refresh_from_db()
        self.assertEqual(unlinked.source_public_crop_id, own_entry.id)
        self.assertEqual(unlinked.library_pinned_fields, ['growth_duration_pre_cultivation_days'])
        self.assertEqual(unlinked.growth_duration_days, 100)

    # --- sync -----------------------------------------------------------------

    def test_sync_pins_fields_in_the_same_transaction(self):
        Crop.objects.filter(pk=self.kultur.pk).update(
            growth_duration_pre_cultivation_days=75, harvest_duration_days=45,
            is_modified_from_source=True,
        )
        self.kultur.refresh_from_db()
        version = self.entry.version

        response = self._sync(
            self.kultur, pin_fields=[GROWTH_FIELD], push_fields=['harvest_duration_days'],
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.entry.refresh_from_db()
        self.kultur.refresh_from_db()
        self.assertEqual(self.entry.harvest_duration_days, 45)
        # The pinned value is never shared.
        self.assertEqual(self.entry.growth_duration_days, 60)
        self.assertEqual(self.entry.version, version + 1)
        self.assertEqual(self.kultur.library_pinned_fields, [GROWTH_FIELD])
        self.assertEqual(self.kultur.source_public_version, self.entry.version)
        self.assertFalse(self.kultur.is_modified_from_source)
        self.assertEqual(response.data['crop']['public_publish_blocked_reason'], 'no_local_changes')
        latest = (
            EntityRevision.objects.filter(entity_type='crop', object_id=self.kultur.id)
            .order_by('-id').first()
        )
        self.assertEqual(latest.snapshot['library_pinned_fields'], [GROWTH_FIELD])

    def test_sync_releases_a_pin_chosen_for_the_library_value(self):
        self._pin(self.kultur, ['growth_duration_days'])
        self._patch(self.kultur, {'growth_duration_days': 75})

        response = self._sync(self.kultur, pull_fields=['growth_duration_days'])

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.growth_duration_days, 60)
        self.assertEqual(self.kultur.library_pinned_fields, [])

    def test_sync_shares_a_pinned_value_only_when_its_pin_is_released_explicitly(self):
        self._pin(self.kultur, ['growth_duration_days'])
        self._patch(self.kultur, {'growth_duration_days': 75})

        response = self._sync(self.kultur, push_fields=['growth_duration_days'])

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.entry.refresh_from_db()
        self.kultur.refresh_from_db()
        self.assertEqual(self.entry.growth_duration_days, 75)
        self.assertEqual(self.kultur.library_pinned_fields, [])

    def test_sync_keeps_pins_the_decision_does_not_name(self):
        self._pin(self.kultur, ['growth_duration_pre_cultivation_days'])
        Crop.objects.filter(pk=self.kultur.pk).update(harvest_duration_days=45)
        self.kultur.refresh_from_db()

        response = self._sync(self.kultur, pull_fields=['harvest_duration_days'])

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.library_pinned_fields, [GROWTH_FIELD])

    def test_sync_rejects_a_field_both_pinned_and_pushed(self):
        Crop.objects.filter(pk=self.kultur.pk).update(growth_duration_pre_cultivation_days=75)
        self.kultur.refresh_from_db()

        response = self._sync(
            self.kultur, pin_fields=[GROWTH_FIELD], push_fields=[GROWTH_FIELD],
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['fields'], ['growth_duration_pre_cultivation_days'])

    def test_sync_rejects_pinning_name(self):
        Crop.objects.filter(pk=self.kultur.pk).update(name='Mangold lokal')
        self.kultur.refresh_from_db()

        response = self._sync(self.kultur, pin_fields=['name'])

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'library_pin_field_not_allowed')

    def _local_kultur_edits(self):
        Crop.objects.filter(pk=self.kultur.pk).update(
            name='Mangold lokal',
            notes='Local notes',
            nutrient_demand='high',
            cultivation_types=['direct_sowing', 'pre_cultivation'],
            cultivation_type='direct_sowing',
            growth_duration_pre_cultivation_days=75,
            harvest_duration_days=45,
            propagation_duration_days=20,
            harvest_method='per_sqm',
            expected_yield=Decimal('16.00'),
            row_spacing_m=0.4,
            thousand_kernel_weight_g=Decimal('14.00'),
        )
        self.kultur.refresh_from_db()

    def _sync_preview(self, crop, public_crop=None):
        response = self.client.get(
            self._crop_url(crop, 'public-sync/'),
            {'public_crop_id': (public_crop or self.entry).id},
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return {change['field']: change for change in response.data['changes']}

    def test_sync_preview_offers_every_field_but_the_identity_on_a_kultur(self):
        self._local_kultur_edits()

        changes = self._sync_preview(self.kultur)

        self.assertIn('nutrient_demand', changes)
        self.assertIn('row_spacing_m', changes)
        self.assertFalse(changes['name']['pinnable'])
        self.assertEqual(changes['name']['pin_blocked_reason'], 'identity')
        for field, change in changes.items():
            if field == 'name':
                continue
            with self.subTest(field=field):
                self.assertTrue(change['pinnable'])
                self.assertIsNone(change['pin_blocked_reason'])

    def _clear_local_notes_and_propagation(self, notes=''):
        PublicCrop.objects.filter(pk=self.entry.pk).update(propagation_duration_days=14)
        Crop.objects.filter(pk=self.kultur.pk).update(notes=notes, propagation_duration_days=None)
        self.kultur.refresh_from_db()

    def test_sync_preview_offers_only_the_library_value_for_an_empty_local_value(self):
        # Whitespace-only text is as empty as a blank (`is_unset_crop_value`).
        self._clear_local_notes_and_propagation(notes='  \n ')

        changes = self._sync_preview(self.kultur)

        for field in ('notes', 'propagation_duration_days'):
            with self.subTest(field=field):
                self.assertFalse(changes[field]['pushable'])
                self.assertEqual(changes[field]['push_blocked_reason'], 'empty')
                self.assertFalse(changes[field]['pinnable'])
                self.assertEqual(changes[field]['pin_blocked_reason'], 'empty')

    def test_sync_rejects_sharing_or_pinning_an_empty_local_value(self):
        self._clear_local_notes_and_propagation()

        pushed = self._sync(self.kultur, push_fields=['notes', 'propagation_duration_days'])
        pinned = self._sync(self.kultur, pin_fields=['propagation_duration_days'])

        self.assertEqual(pushed.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(pushed.data['code'], 'public_crop_sync_field_empty')
        self.assertEqual(pushed.data['fields'], ['notes', 'propagation_duration_days'])
        self.assertEqual(pinned.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(pinned.data['code'], 'library_pin_field_empty')
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.notes, 'Public notes')
        self.assertEqual(self.entry.propagation_duration_days, 14)

    def test_sync_takes_the_library_value_for_an_empty_local_value(self):
        self._clear_local_notes_and_propagation()

        response = self._sync(self.kultur, pull_fields=['notes', 'propagation_duration_days'])

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.notes, 'Public notes')
        self.assertEqual(self.kultur.propagation_duration_days, 14)

    def test_sync_pins_every_field_but_the_identity_on_a_kultur(self):
        self._local_kultur_edits()
        fields = sorted(set(self._sync_preview(self.kultur)) - {'name'})

        response = self._sync(self.kultur, pull_fields=['name'], pin_fields=fields)

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.library_pinned_fields, fields)
        self.assertIn('nutrient_demand', fields)

    def _linked_sorte(self):
        variety_entry = PublicCrop.objects.create(
            name='Mangold', variety='Bright Lights', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species, created_by=self.other_user, growth_duration_days=55,
        )
        ensure_public_crop_revision(variety_entry)
        sorte = Crop.objects.create(
            name='Mangold', variety='Bright Lights', crop_species=self.species,
            growth_duration_days=55, project=self.project,
        )
        link_project_crop_to_public_reference(crop=sorte, public_crop=variety_entry, pull_fields=[])
        Crop.objects.filter(pk=sorte.pk).update(
            growth_duration_pre_cultivation_days=70, nutrient_demand='high', notes='Sorte notes',
        )
        sorte.refresh_from_db()
        variety_entry.refresh_from_db()
        return sorte, variety_entry

    def _sync_entry(self, crop, public_crop, **fields):
        return self.client.post(
            self._crop_url(crop, 'public-sync/'),
            {'public_crop_id': public_crop.id, 'base_version': public_crop.version, **fields},
            format='json',
        )

    def test_sync_rejects_only_species_invariant_pins_on_a_linked_sorte(self):
        sorte, variety_entry = self._linked_sorte()

        for field in ('crop_family', 'nutrient_demand', 'rotation_break_years'):
            with self.subTest(field=field):
                response = self._sync_entry(sorte, variety_entry, pin_fields=[field])
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertEqual(response.data['code'], 'library_pin_field_not_allowed')
                self.assertEqual(response.data['fields'], [field])

        changes = self._sync_preview(sorte, variety_entry)
        self.assertTrue(changes['growth_duration_pre_cultivation_days']['pinnable'])
        self.assertTrue(changes['notes']['pinnable'])
        response = self._sync_entry(
            sorte, variety_entry, pin_fields=['growth_duration_pre_cultivation_days', 'notes'],
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        sorte.refresh_from_db()
        self.assertEqual(sorte.library_pinned_fields, [GROWTH_FIELD, 'notes'])

    def test_pinned_fields_are_never_part_of_a_publish_payload(self):
        self._pin(self.kultur, ['growth_duration_days', 'notes'])

        payload = build_public_crop_payload(self.kultur)

        self.assertNotIn('growth_duration_days', payload)
        self.assertNotIn('notes', payload)
        self.assertIn('harvest_duration_days', payload)

    # --- lifecycle --------------------------------------------------------------

    def test_unlink_clears_the_pins_and_restore_brings_them_back(self):
        self._pin(self.kultur, ['growth_duration_pre_cultivation_days'])
        pinned_revision = (
            EntityRevision.objects.filter(entity_type='crop', object_id=self.kultur.id)
            .order_by('-id').first()
        )

        response = self.client.post(self._crop_url(self.kultur, 'unlink-public-crop/'))

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.library_pinned_fields, [])
        self.assertEqual(response.data['library_pinned_fields'], [])

        response = self.client.post(
            self._crop_url(self.kultur, 'restore/'),
            {'history_id': pinned_revision.id},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.source_public_crop_id, self.entry.id)
        self.assertEqual(self.kultur.library_pinned_fields, [GROWTH_FIELD])

    def test_restore_without_the_link_does_not_restore_pins(self):
        self._pin(self.kultur, ['growth_duration_days'])
        pinned_revision = (
            EntityRevision.objects.filter(entity_type='crop', object_id=self.kultur.id)
            .order_by('-id').first()
        )
        snapshot = {**pinned_revision.snapshot, 'source_public_crop_id': None}
        EntityRevision.objects.filter(pk=pinned_revision.pk).update(snapshot=snapshot)
        self.client.post(self._crop_url(self.kultur, 'unlink-public-crop/'))

        self.client.post(
            self._crop_url(self.kultur, 'restore/'),
            {'history_id': pinned_revision.id},
            format='json',
        )

        self.kultur.refresh_from_db()
        self.assertIsNone(self.kultur.source_public_crop_id)
        self.assertEqual(self.kultur.library_pinned_fields, [])

    # --- inheritance --------------------------------------------------------------

    def test_a_sorte_inherits_the_pinned_kultur_value_and_syncs_it_with_its_own_entry(self):
        Crop.objects.filter(pk=self.kultur.pk).update(crop_species=self.species)
        self._pin(self.kultur, ['growth_duration_pre_cultivation_days'])
        self._patch(self.kultur, {'growth_duration_pre_cultivation_days': 75})
        variety_entry = PublicCrop.objects.create(
            name='Mangold', variety='Bright Lights', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species, created_by=self.other_user,
            growth_duration_days=60, harvest_duration_days=30, expected_yield=Decimal('2.50'),
            notes='Public notes', **self.CULTIVATION,
        )
        sorte = Crop.objects.create(
            name='Mangold', variety='Bright Lights', crop_species=self.species,
            project=self.project, harvest_duration_days=30, expected_yield=Decimal('2.50'),
            notes='Public notes', **self.CULTIVATION,
        )
        link_project_crop_to_public_reference(crop=sorte, public_crop=variety_entry, pull_fields=[])
        sorte.refresh_from_db()

        data = self._get(sorte).data

        # Inherits the Kultur's pinned value...
        self.assertEqual(data['effective_values']['growth_duration_pre_cultivation_days'], 75)
        self.assertIn('growth_duration_pre_cultivation_days', data['inherited_fields'])
        # ...which its own link compares like any other value: the Kultur's pin
        # does not reach the Sorte's own entry.
        self.assertEqual(
            [field for field, _local, _public in public_crop_update_changes(sorte)],
            ['growth_duration_pre_cultivation_days'],
        )

        # Pinning the inherited field on the Sorte keeps it inheriting.
        self._pin(sorte, ['growth_duration_pre_cultivation_days'])
        self.assertIsNone(sorte.growth_duration_days)
        self.assertEqual(public_crop_update_changes(sorte), [])
        self.assertEqual(self._get(sorte).data['public_publish_blocked_reason'], 'no_local_changes')


class AutomaticTrustContainmentApiTest(DRFAPITestCase):
    """#2413: age, activity and a revoked automatic promotion never write the library live.

    The account is a month old and its project template brings far more than
    three crops and planting plans, which used to promote it automatically.
    """

    ENTRY_NOTES = 'Researched note'

    def setUp(self):
        self.user = User.objects.create_user(
            username='seasoned-grower', email='seasoned-grower@example.com',
            password='testpass', is_active=True,
        )
        User.objects.filter(pk=self.user.pk).update(
            date_joined=timezone.now() - timedelta(days=30),
        )
        self.user.refresh_from_db()
        demo = create_personal_demo_project(user=self.user, language_code='en')
        self.project = demo.project
        record_acceptance(self.user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        author = User.objects.create_user(
            username='library-author', email='library-author@example.com', is_active=True,
        )
        entry = PublicCrop.objects.create(
            name='Synthetic lettuce', variety='', status=PublicCrop.STATUS_PUBLISHED,
            created_by=author, notes='Earlier researched note', original_language_code='en',
        )
        self.entry = update_public_crop_directly(
            public_crop=entry, user=author, data={'notes': self.ENTRY_NOTES},
        )

    def _revoke_automatic_promotion(self) -> None:
        """The state migration accounts 0022 leaves an automatically promoted account in."""
        promoted_at = timezone.now() - timedelta(days=20)
        AccountTrustProfile.objects.update_or_create(user=self.user, defaults={
            'trust_level': AccountTrustProfile.TRUST_NEW,
            'established_at': promoted_at,
            'write_limit_lifted_at': promoted_at,
            'automatic_trust_revoked_at': timezone.now(),
        })

    def _edit(self, client: APIClient, notes: str):
        url = f'/openfarmplanner/api/public-crops/{self.entry.id}/'
        return client.patch(url, {'notes': notes}, format='json')

    def _assert_entry_unchanged(self, entry: PublicCrop, notes: str, version: int) -> None:
        entry.refresh_from_db()
        self.assertEqual(
            (entry.notes, entry.version, entry.status),
            (notes, version, PublicCrop.STATUS_PUBLISHED),
        )

    def _publish(self, crop: Crop, **extra):
        return self.client.post(
            f'/openfarmplanner/api/crops/{crop.id}/publish-public/',
            {'accepted_public_library_terms': True, 'original_language_code': 'en', **extra},
            format='json',
        )

    def _own_published_crop(self, name: str) -> tuple[Crop, PublicCrop]:
        """A crop the account published live while it was still established."""
        species = CropSpecies.objects.create(name=name)
        crop = Crop.objects.create(
            project=self.project, name=name, variety='Synthetic', crop_species=species,
            growth_duration_days=60, harvest_duration_days=30, notes='Published note',
        )
        grant_established_trust(self.user)
        response = self._publish(crop, crop_species_id=species.id)
        self.assertIn(
            response.status_code, (status.HTTP_200_OK, status.HTTP_201_CREATED), response.data,
        )
        crop.refresh_from_db()
        entry = crop.source_public_crop
        self.assertEqual(entry.status, PublicCrop.STATUS_PUBLISHED)
        self._revoke_automatic_promotion()
        Crop.objects.filter(pk=crop.pk).update(
            notes='Overwriting note', growth_duration_pre_cultivation_days=999,
        )
        crop.refresh_from_db()
        return crop, entry

    def test_old_account_with_a_template_project_stays_moderated_across_repeated_edits(self):
        crops = Crop.objects.filter(project=self.project, deleted_at__isnull=True).count()
        plans = PlantingPlan.objects.filter(project=self.project).count()
        self.assertGreater(crops + plans, 3)

        for notes in ('Wider lettuce spacing', 'Even wider lettuce spacing', 'Implausible yield'):
            response = self._edit(self.client, notes)
            self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN, response.data)
            self.assertEqual(response.data['code'], 'library_editor_moderator_required')

        self._assert_entry_unchanged(self.entry, self.ENTRY_NOTES, 2)
        self.assertFalse(PublicCropChangeProposal.objects.filter(proposed_by=self.user).exists())
        self.assertEqual(resolve_trust_level(self.user), AccountTrustProfile.TRUST_NEW)
        promoted = AccountTrustProfile.objects.filter(user=self.user, established_at__isnull=False)
        self.assertFalse(promoted.exists())

    def test_revoked_promotion_refuses_wiki_and_token_edits_and_queues_restores(self):
        self._revoke_automatic_promotion()

        edit = self._edit(self.client, 'Overwriting a researched recommendation')
        restore = self.client.post(
            f'/openfarmplanner/api/public-crops/{self.entry.id}/revert/',
            {'version': 1, 'base_version': 2}, format='json',
        )
        _token, raw_token = ProjectApiToken.create_token(
            user=self.user, project=self.project, name='Agent token',
            scope=ProjectApiToken.SCOPE_WRITE,
        )
        token_client = APIClient()
        token_client.credentials(
            HTTP_AUTHORIZATION=f'Bearer {raw_token}', HTTP_X_CLIENT_DECLARED_TYPE='agent',
        )
        token_edit = self._edit(token_client, 'Agent overwrite')

        # Direct editor writes are moderator-only (#2417); the restore still queues.
        for response in (edit, token_edit):
            self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN, response.data)
            self.assertEqual(response.data['code'], 'library_editor_moderator_required')
        self.assertEqual(restore.status_code, status.HTTP_202_ACCEPTED, restore.data)
        self._assert_entry_unchanged(self.entry, self.ENTRY_NOTES, 2)
        proposals = PublicCropChangeProposal.objects.filter(
            public_crop=self.entry, proposed_by=self.user,
        )
        self.assertEqual(list(proposals.values_list('origin_api', flat=True)), [False])

    def test_revoked_promotion_queues_a_republish_over_an_owned_live_entry(self):
        crop, entry = self._own_published_crop('Synthetic chard')
        notes, version = entry.notes, entry.version

        response = self._publish(crop)

        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED, response.data)
        self.assertEqual(response.data['operation'], 'pending_moderation')
        kind = response.data['change_proposal']['kind']
        self.assertEqual(kind, PublicCropChangeProposal.KIND_EDIT)
        self._assert_entry_unchanged(entry, notes, version)
        self.assertNotEqual(entry.growth_duration_days, 999)

    def test_revoked_promotion_queues_a_project_sync_push(self):
        crop, entry = self._own_published_crop('Synthetic beet')
        notes, version = entry.notes, entry.version

        response = self.client.post(
            f'/openfarmplanner/api/crops/{crop.id}/public-sync/',
            {
                'public_crop_id': entry.id, 'pull_fields': [], 'push_fields': ['notes'],
                'base_version': version,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['operation'], 'pending_moderation')
        self._assert_entry_unchanged(entry, notes, version)
        proposal = PublicCropChangeProposal.objects.get(
            public_crop=entry, status=PublicCropChangeProposal.STATUS_PENDING,
        )
        self.assertEqual(
            proposal.proposed_data,
            {'notes': 'Overwriting note', '_notes_language_code': 'en'},
        )


class VarietyInheritedValueContributionTest(DRFAPITestCase):
    """#2417: values a Sorte only inherits from its private Kultur are no variety data."""

    def setUp(self):
        self.user = User.objects.create_user(
            username='inherit-user', email='inherit@example.com', password='testpass',
            is_active=True,
        )
        self.project = Project.objects.create(name='Inherit Project', slug='inherit-project')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        grant_established_trust(self.user)
        record_acceptance(self.user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        self.species = CropSpecies.objects.create(name='Lettuce')
        CropSpeciesTranslation.objects.create(
            species=self.species, language_code='de', common_name='Salat',
        )
        self.kultur = Crop.objects.create(
            name='Salat',
            variety='',
            crop_species=self.species,
            growth_duration_days=55,
            harvest_duration_days=25,
            row_spacing_m=0.3,
            distance_within_row_m=0.25,
            expected_yield=2.5,
            project=self.project,
        )

    def _sorte(self, variety: str, **values) -> Crop:
        return Crop.objects.create(
            name='Salat', variety=variety, crop_species=self.species, project=self.project,
            **values,
        )

    def _publish(self, crop: Crop):
        return self.client.post(
            f'/openfarmplanner/api/crops/{crop.id}/publish-public/',
            {
                'accepted_public_library_terms': True,
                'crop_species_id': self.species.id,
                'original_language_code': 'de',
            },
            format='json',
        )

    def test_six_inheriting_varieties_publish_no_override_sets(self):
        sorten = [self._sorte(f'Sorte {number}') for number in range(1, 7)]
        for sorte in sorten:
            self.assertEqual(self._publish(sorte).status_code, status.HTTP_201_CREATED)

        general_entry = find_general_public_crop(self.species)
        self.assertEqual(general_entry.growth_duration_days, 55)
        self.assertEqual(general_entry.row_spacing_m, 0.3)
        entries = PublicCrop.objects.filter(source_project_crop__in=sorten)
        self.assertEqual(entries.count(), 6)
        for entry in entries:
            for field in (
                'growth_duration_days', 'harvest_duration_days', 'row_spacing_m',
                'distance_within_row_m', 'expected_yield',
            ):
                self.assertIsNone(getattr(entry, field), (entry.variety, field))
        for sorte in sorten:
            sorte.refresh_from_db()
            self.assertEqual(public_crop_update_changes(sorte), [])
            self.assertFalse(has_pending_public_crop_update(sorte))

    def test_a_real_variety_difference_is_published_alongside_inherited_values(self):
        sorte = self._sorte('Eigen', row_spacing_m=0.2)

        self.assertEqual(self._publish(sorte).status_code, status.HTTP_201_CREATED)

        entry = PublicCrop.objects.get(source_project_crop=sorte)
        self.assertEqual(entry.row_spacing_m, 0.2)
        self.assertIsNone(entry.growth_duration_days)
        self.assertIsNone(entry.expected_yield)

    def test_changing_the_kultur_later_leaves_published_varieties_unchanged(self):
        sorte = self._sorte('Später')
        self.assertEqual(self._publish(sorte).status_code, status.HTTP_201_CREATED)
        entry = PublicCrop.objects.get(source_project_crop=sorte)
        version = entry.version

        for spacing in (0.31, 0.32, 0.33):
            response = self.client.patch(
                f'/openfarmplanner/api/crops/{self.kultur.id}/',
                {'row_spacing_cm': spacing * 100},
                format='json',
            )
            self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)

        entry.refresh_from_db()
        self.assertEqual(entry.version, version)
        self.assertIsNone(entry.row_spacing_m)
        sorte.refresh_from_db()
        self.assertEqual(public_crop_update_changes(sorte), [])

    def _sync_preview(self, crop: Crop, entry: PublicCrop):
        return self.client.get(
            f'/openfarmplanner/api/crops/{crop.id}/public-sync/', {'public_crop_id': entry.id},
        )

    def test_sync_preview_flags_inherited_values_and_hides_those_left_to_the_general_entry(self):
        sorte = self._sorte('Linked')
        self.assertEqual(self._publish(sorte).status_code, status.HTTP_201_CREATED)
        entry = PublicCrop.objects.get(source_project_crop=sorte)
        PublicCrop.objects.filter(pk=entry.pk).update(growth_duration_pre_cultivation_days=48)

        response = self._sync_preview(sorte, entry)

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        changes = {change['field']: change for change in response.data['changes']}
        # The entry's own variety value differs from the inherited one: shown, marked.
        self.assertEqual(changes['growth_duration_pre_cultivation_days']['local_value'], 55)
        self.assertTrue(changes['growth_duration_pre_cultivation_days']['local_inherited'])
        # Fields the entry leaves to its general entry are no difference at all.
        self.assertNotIn('row_spacing_m', changes)
        self.assertNotIn('expected_yield', changes)

    def test_an_explicit_sync_push_shares_an_inherited_value(self):
        sorte = self._sorte('Explicit')
        self.assertEqual(self._publish(sorte).status_code, status.HTTP_201_CREATED)
        entry = PublicCrop.objects.get(source_project_crop=sorte)

        response = self.client.post(
            f'/openfarmplanner/api/crops/{sorte.id}/public-sync/',
            {
                'public_crop_id': entry.id,
                'pull_fields': [],
                'push_fields': ['row_spacing_m'],
                'base_version': entry.version,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        entry.refresh_from_db()
        self.assertEqual(entry.row_spacing_m, 0.3)
        self.assertIsNone(entry.growth_duration_days)
        sorte.refresh_from_db()
        self.assertIsNone(sorte.row_spacing_m)


class LinkedCropSeedRateSyncRegressionTest(DRFAPITestCase):
    """#2481: saving a linked crop keeps unchanged seed demand out of library diffs."""

    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='seed-sync-user', email='seed-sync@example.com', password='testpass',
            is_active=True,
        )
        self.maintainer = User.objects.create_user(
            username='seed-sync-maintainer', email='seed-sync-maint@example.com',
            password='testpass', is_active=True,
        )
        self.project = Project.objects.create(name='Seed Sync Project', slug='seed-sync-project')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        grant_established_trust(self.user)
        record_acceptance(self.user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)

        self.species, _ = CropSpecies.objects.get_or_create(
            name_normalized='zucchini',
            defaults={'name': 'Zucchini'},
        )
        CropSpeciesTranslation.objects.get_or_create(
            species=self.species,
            language_code='de',
            defaults={'common_name': 'Zucchini'},
        )
        self.general_entry = PublicCrop.objects.create(
            name='Zucchini',
            variety='',
            crop_species=self.species,
            cultivation_type='pre_cultivation',
            cultivation_types=['pre_cultivation'],
            growth_duration_days=50,
            harvest_duration_days=70,
            seed_rate_by_cultivation={'pre_cultivation': {'value': 1, 'unit': 'seeds_per_plant'}},
            seed_rate_value=None,
            seed_rate_unit=None,
            created_by=self.maintainer,
            status=PublicCrop.STATUS_PUBLISHED,
        )
        self.entry = PublicCrop.objects.create(
            name='Zucchini',
            variety='Costata Romanesco',
            crop_species=self.species,
            cultivation_type='pre_cultivation',
            cultivation_types=['pre_cultivation'],
            growth_duration_days=50,
            harvest_duration_days=70,
            seed_rate_by_cultivation={'pre_cultivation': {'value': 1, 'unit': 'seeds_per_plant'}},
            seed_rate_value=None,
            seed_rate_unit=None,
            created_by=self.maintainer,
            status=PublicCrop.STATUS_PUBLISHED,
        )

    def _import_linked_variety(self) -> Crop:
        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{self.entry.id}/import/',
            {'mode': 'auto', 'establish_link': True},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        return Crop.objects.get(pk=response.data['crop']['id'])

    def test_editing_non_seed_field_and_opening_sync_lists_only_that_field(self) -> None:
        crop = self._import_linked_variety()
        self.assertIsNone(crop.seed_rate_value)
        self.assertIsNone(crop.seed_rate_unit)

        save_response = self.client.put(
            f'/openfarmplanner/api/crops/{crop.id}/',
            {
                'name': crop.name,
                'variety': crop.variety,
                'cultivation_type': 'pre_cultivation',
                'cultivation_types': ['pre_cultivation'],
                'growth_duration_days': 50,
                'harvest_duration_days': 72,
                'seed_rate_by_cultivation': {
                    'pre_cultivation': {'value': 1, 'unit': 'seeds_per_plant'},
                },
                'seed_rate_value': None,
                'seed_rate_unit': None,
            },
            format='json',
        )
        self.assertEqual(save_response.status_code, status.HTTP_200_OK, save_response.data)

        crop.refresh_from_db()
        self.assertIsNone(crop.seed_rate_value)
        self.assertIsNone(crop.seed_rate_unit)

        sync_response = self.client.get(
            f'/openfarmplanner/api/crops/{crop.id}/public-sync/',
            {'public_crop_id': self.entry.id},
        )
        self.assertEqual(sync_response.status_code, status.HTTP_200_OK, sync_response.data)
        fields = [change['field'] for change in sync_response.data['changes']]
        self.assertEqual(fields, ['harvest_duration_days'])

    def test_existing_mirrored_legacy_seed_rate_is_ignored_when_rates_match(self) -> None:
        crop = self._import_linked_variety()
        # Simulate a crop saved before the serializer fix that already wrote
        # mirrored legacy seed_rate_value/seed_rate_unit alongside an edit.
        Crop.objects.filter(pk=crop.pk).update(
            harvest_duration_days=72,
            seed_rate_value=1.0,
            seed_rate_unit='seeds_per_plant',
            is_modified_from_source=True,
        )

        sync_response = self.client.get(
            f'/openfarmplanner/api/crops/{crop.id}/public-sync/',
            {'public_crop_id': self.entry.id},
        )
        self.assertEqual(sync_response.status_code, status.HTTP_200_OK, sync_response.data)
        fields = [change['field'] for change in sync_response.data['changes']]
        self.assertEqual(fields, ['harvest_duration_days'])

    def test_actually_changed_seed_demand_still_appears_and_can_be_shared(self) -> None:
        crop = self._import_linked_variety()

        save_response = self.client.put(
            f'/openfarmplanner/api/crops/{crop.id}/',
            {
                'name': crop.name,
                'variety': crop.variety,
                'cultivation_type': 'pre_cultivation',
                'cultivation_types': ['pre_cultivation'],
                'growth_duration_days': 50,
                'harvest_duration_days': 70,
                'seed_rate_pre_cultivation_value': 2,
                'seed_rate_pre_cultivation_unit': 'seeds_per_plant',
                'seed_rate_by_cultivation': {
                    'pre_cultivation': {'value': 2, 'unit': 'seeds_per_plant'},
                },
                'seed_rate_value': None,
                'seed_rate_unit': None,
            },
            format='json',
        )
        self.assertEqual(save_response.status_code, status.HTTP_200_OK, save_response.data)

        sync_response = self.client.get(
            f'/openfarmplanner/api/crops/{crop.id}/public-sync/',
            {'public_crop_id': self.entry.id},
        )
        self.assertEqual(sync_response.status_code, status.HTTP_200_OK, sync_response.data)
        changes = {change['field']: change for change in sync_response.data['changes']}
        self.assertEqual(list(changes), ['seed_rate_by_cultivation'])
        self.assertTrue(changes['seed_rate_by_cultivation']['pushable'])
        self.assertEqual(
            changes['seed_rate_by_cultivation']['local_value'],
            {'pre_cultivation': {'value': 2, 'unit': 'seeds_per_plant'}},
        )

        push_response = self.client.post(
            f'/openfarmplanner/api/crops/{crop.id}/public-sync/',
            {
                'public_crop_id': self.entry.id,
                'pull_fields': [],
                'push_fields': ['seed_rate_by_cultivation'],
                'base_version': self.entry.version,
            },
            format='json',
        )
        self.assertEqual(push_response.status_code, status.HTTP_200_OK, push_response.data)
        self.entry.refresh_from_db()
        self.assertEqual(
            self.entry.seed_rate_by_cultivation,
            {'pre_cultivation': {'value': 2, 'unit': 'seeds_per_plant'}},
        )
        self.assertIsNone(self.entry.seed_rate_value)
        self.assertIsNone(self.entry.seed_rate_unit)

        after_response = self.client.get(
            f'/openfarmplanner/api/crops/{crop.id}/public-sync/',
            {'public_crop_id': self.entry.id},
        )
        self.assertEqual(after_response.status_code, status.HTTP_200_OK, after_response.data)
        self.assertEqual(after_response.data['changes'], [])

    def test_local_only_patch_does_not_populate_legacy_seed_rate_or_flag_divergence(self) -> None:
        crop = self._import_linked_variety()

        patch_response = self.client.patch(
            f'/openfarmplanner/api/crops/{crop.id}/',
            {'tags': ['Sommer']},
            format='json',
        )
        self.assertEqual(patch_response.status_code, status.HTTP_200_OK, patch_response.data)
        crop.refresh_from_db()
        self.assertIsNone(crop.seed_rate_value)
        self.assertIsNone(crop.seed_rate_unit)
        self.assertFalse(crop.is_modified_from_source)


class PublicCropUpdateTargetCropTests(DRFAPITestCase):
    """Regression tests for explicit target_crop_id on library updates (#2830)."""

    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='target_grower', email='target@example.com', password='password123',
        )
        self.maintainer = User.objects.create_user(
            username='target_maintainer',
            email='target_maintainer@example.com',
            password='password123',
            is_staff=True,
        )
        self.project = Project.objects.create(name='Main Farm', slug='main-farm-2830')
        ProjectMembership.objects.create(
            project=self.project, user=self.user, role=ProjectMembership.ROLE_ADMIN,
        )
        self.other_project = Project.objects.create(name='Other Farm', slug='other-farm-2830')
        ProjectMembership.objects.create(
            project=self.other_project, user=self.user, role=ProjectMembership.ROLE_ADMIN,
        )
        self.species = CropSpecies.objects.create(name='Tomate Target2830')
        self.entry = PublicCrop.objects.create(
            name=self.species.name,
            variety='',
            crop_species=self.species,
            status=PublicCrop.STATUS_PUBLISHED,
            version=1,
            botanical_name='',
            growth_duration_days=65,
            harvest_duration_days=30,
            expected_yield=4.0,
            notes='v1 notes',
            created_by=self.maintainer,
            original_language_code='de',
        )
        ensure_public_crop_revision(self.entry)
        self.kultur = Crop.objects.create(
            project=self.project,
            crop_species=self.species,
            name=self.species.name,
            variety='',
            source_public_crop=self.entry,
            derived_from_public_crop=self.entry,
            source_public_version=1,
            botanical_name='',
            growth_duration_days=65,
            harvest_duration_days=30,
            expected_yield=4.0,
            notes='v1 notes',
        )
        self.sorte = Crop.objects.create(
            project=self.project,
            crop_species=self.species,
            name=self.species.name,
            variety='Roma',
            source_public_crop=self.entry,
            derived_from_public_crop=self.entry,
            source_public_version=1,
            botanical_name='',
            growth_duration_days=65,
            harvest_duration_days=30,
            expected_yield=4.0,
            notes='v1 notes',
        )
        self.assertGreater(self.sorte.id, self.kultur.id)
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.pk)

    def _bump_entry(self, **data) -> None:
        update_public_crop_directly(
            public_crop=self.entry, user=self.maintainer, data=data,
        )
        self.entry.refresh_from_db()

    def _import_url(self, entry: PublicCrop | None = None) -> str:
        target = entry or self.entry
        return f'/openfarmplanner/api/public-crops/{target.id}/import/'

    def test_apply_update_to_kultur_leaves_higher_id_linked_sorte_untouched(self) -> None:
        self._bump_entry(growth_duration_days=85, expected_yield=5.5, notes='v2 notes')
        sorte_revisions_before = EntityRevision.objects.filter(
            entity_type='crop', object_id=self.sorte.id,
        ).count()
        kultur_revisions_before = EntityRevision.objects.filter(
            entity_type='crop', object_id=self.kultur.id,
        ).count()

        preview = self.client.get(
            f'/openfarmplanner/api/crops/{self.kultur.id}/public-update/',
        )
        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        self.assertTrue(preview.data['available'])

        response = self.client.post(
            self._import_url(),
            {
                'mode': 'update',
                'target_crop_id': self.kultur.id,
                'base_version': self.entry.version,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['operation'], 'updated')
        self.assertEqual(response.data['crop']['id'], self.kultur.id)

        self.kultur.refresh_from_db()
        self.sorte.refresh_from_db()
        self.assertEqual(self.kultur.growth_duration_days, 85)
        self.assertEqual(self.kultur.expected_yield, 5.5)
        self.assertEqual(self.kultur.notes, 'v2 notes')
        self.assertEqual(self.kultur.source_public_version, self.entry.version)
        self.assertEqual(
            EntityRevision.objects.filter(
                entity_type='crop', object_id=self.kultur.id,
            ).count(),
            kultur_revisions_before + 1,
        )

        self.assertEqual(self.sorte.growth_duration_days, 65)
        self.assertEqual(self.sorte.expected_yield, 4.0)
        self.assertEqual(self.sorte.notes, 'v1 notes')
        self.assertEqual(self.sorte.source_public_version, 1)
        self.assertEqual(
            EntityRevision.objects.filter(
                entity_type='crop', object_id=self.sorte.id,
            ).count(),
            sorte_revisions_before,
        )

    def test_apply_update_to_sorte_leaves_linked_kultur_untouched(self) -> None:
        self._bump_entry(growth_duration_days=90, notes='v2 notes')
        kultur_revisions_before = EntityRevision.objects.filter(
            entity_type='crop', object_id=self.kultur.id,
        ).count()
        sorte_revisions_before = EntityRevision.objects.filter(
            entity_type='crop', object_id=self.sorte.id,
        ).count()

        response = self.client.post(
            self._import_url(),
            {
                'mode': 'update',
                'target_crop_id': self.sorte.id,
                'base_version': self.entry.version,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['crop']['id'], self.sorte.id)

        self.kultur.refresh_from_db()
        self.sorte.refresh_from_db()
        self.assertEqual(self.sorte.variety, 'Roma')
        self.assertEqual(self.sorte.growth_duration_days, 90)
        self.assertEqual(self.sorte.notes, 'v2 notes')
        self.assertEqual(self.sorte.source_public_version, self.entry.version)
        self.assertEqual(
            EntityRevision.objects.filter(
                entity_type='crop', object_id=self.sorte.id,
            ).count(),
            sorte_revisions_before + 1,
        )

        self.assertEqual(self.kultur.growth_duration_days, 65)
        self.assertEqual(self.kultur.notes, 'v1 notes')
        self.assertEqual(self.kultur.source_public_version, 1)
        self.assertEqual(
            EntityRevision.objects.filter(
                entity_type='crop', object_id=self.kultur.id,
            ).count(),
            kultur_revisions_before,
        )

    def test_keep_local_pin_on_kultur_succeeds_when_sorte_has_higher_id(self) -> None:
        self.kultur.botanical_name = 'Solanum lycopersicum'
        self.kultur.save()
        self._bump_entry(growth_duration_days=88, notes='v2 notes')
        sorte_revisions_before = EntityRevision.objects.filter(
            entity_type='crop', object_id=self.sorte.id,
        ).count()

        preview = self.client.get(
            f'/openfarmplanner/api/crops/{self.kultur.id}/public-update/',
        )
        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        changes = {row['field']: row for row in preview.data['changes']}
        self.assertIn('botanical_name', changes)
        self.assertTrue(changes['botanical_name']['pinnable'])

        response = self.client.post(
            self._import_url(),
            {
                'mode': 'update',
                'target_crop_id': self.kultur.id,
                'pin_fields': ['botanical_name'],
                'base_version': self.entry.version,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.kultur.refresh_from_db()
        self.sorte.refresh_from_db()
        self.assertEqual(self.kultur.botanical_name, 'Solanum lycopersicum')
        self.assertEqual(self.kultur.growth_duration_days, 88)
        self.assertEqual(self.kultur.library_pinned_fields, ['botanical_name'])
        self.assertEqual(self.kultur.source_public_version, self.entry.version)
        self.assertEqual(self.sorte.botanical_name, '')
        self.assertEqual(self.sorte.growth_duration_days, 65)
        self.assertEqual(self.sorte.library_pinned_fields, [])
        self.assertEqual(self.sorte.source_public_version, 1)
        self.assertEqual(
            EntityRevision.objects.filter(
                entity_type='crop', object_id=self.sorte.id,
            ).count(),
            sorte_revisions_before,
        )

    def test_reject_update_affects_only_reviewed_crop(self) -> None:
        self._bump_entry(growth_duration_days=92)

        response = self.client.post(
            f'/openfarmplanner/api/crops/{self.kultur.id}/public-update/reject/',
            {},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.kultur.refresh_from_db()
        self.sorte.refresh_from_db()
        self.assertEqual(self.kultur.rejected_public_version, self.entry.version)
        self.assertIsNone(self.sorte.rejected_public_version)
        sorte_detail = self.client.get(
            f'/openfarmplanner/api/crops/{self.sorte.id}/',
        ).data
        self.assertTrue(sorte_detail['public_update_available'])
        self.assertFalse(sorte_detail['public_update_rejected'])

    def test_targetless_update_or_auto_reimport_refused_when_multiple_crops_linked(self) -> None:
        self._bump_entry(growth_duration_days=95)
        revisions_before = EntityRevision.objects.filter(
            entity_type='crop', object_id__in=[self.kultur.id, self.sorte.id],
        ).count()

        for payload in ({'mode': 'update'}, {}):
            with self.subTest(payload=payload):
                response = self.client.post(self._import_url(), payload, format='json')
                self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
                self.assertEqual(response.data['code'], 'multiple_linked_crops')
                self.assertEqual(
                    response.data['linked_crop_ids'], [self.kultur.id, self.sorte.id],
                )

        self.kultur.refresh_from_db()
        self.sorte.refresh_from_db()
        self.assertEqual(self.kultur.growth_duration_days, 65)
        self.assertEqual(self.sorte.growth_duration_days, 65)
        self.assertEqual(self.kultur.source_public_version, 1)
        self.assertEqual(self.sorte.source_public_version, 1)
        self.assertEqual(
            EntityRevision.objects.filter(
                entity_type='crop', object_id__in=[self.kultur.id, self.sorte.id],
            ).count(),
            revisions_before,
        )

    def test_targetless_update_deprecated_fallback_works_with_single_linked_crop(self) -> None:
        self.sorte.source_public_crop = None
        self.sorte.save(update_fields=['source_public_crop'])
        self._bump_entry(growth_duration_days=96)

        response = self.client.post(self._import_url(), {'mode': 'update'}, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.kultur.refresh_from_db()
        self.assertEqual(self.kultur.growth_duration_days, 96)
        self.assertEqual(self.kultur.source_public_version, self.entry.version)

    def test_target_crop_id_security_and_validation(self) -> None:
        self._bump_entry(growth_duration_days=99)
        foreign_crop = Crop.objects.create(
            project=self.other_project,
            crop_species=self.species,
            name=self.species.name,
            variety='',
            source_public_crop=self.entry,
            source_public_version=1,
            growth_duration_days=65,
        )
        unlinked_crop = Crop.objects.create(
            project=self.project, name='Unlinked Radish', variety='', growth_duration_days=30,
        )
        other_entry = PublicCrop.objects.create(
            name='Other Lettuce 2830',
            variety='',
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.maintainer,
            original_language_code='de',
        )
        other_linked = Crop.objects.create(
            project=self.project,
            name='Other Lettuce 2830',
            variety='',
            source_public_crop=other_entry,
            source_public_version=1,
        )
        deleted_crop = Crop.objects.create(
            project=self.project,
            crop_species=self.species,
            name=self.species.name,
            variety='Deleted',
            source_public_crop=self.entry,
            source_public_version=1,
        )
        deleted_crop_id = deleted_crop.id
        Crop.all_objects.filter(pk=deleted_crop_id).update(deleted_at=timezone.now())

        # Foreign, non-existent, deleted, unlinked, and differently-linked targets
        # must all return the identical 400 target_crop_not_linked response.
        for label, bad_id in (
            ('foreign_project', foreign_crop.id),
            ('nonexistent', 99999999),
            ('soft_deleted', deleted_crop_id),
            ('unlinked', unlinked_crop.id),
            ('different_entry', other_linked.id),
        ):
            with self.subTest(case=label):
                res = self.client.post(
                    self._import_url(),
                    {'mode': 'update', 'target_crop_id': bad_id},
                    format='json',
                )
                self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST, res.data)
                self.assertEqual(res.data['code'], 'target_crop_not_linked')

        foreign_crop.refresh_from_db()
        self.assertEqual(foreign_crop.growth_duration_days, 65)
        self.assertEqual(foreign_crop.source_public_version, 1)

        # Invalid types, out-of-range integers, and incompatible mode/link combinations.
        for label, payload, expected_status, expected_code in (
            ('mode_new', {'mode': 'new', 'target_crop_id': self.kultur.id}, 400,
             'invalid_target_crop_id'),
            ('zero', {'mode': 'update', 'target_crop_id': 0}, 400, 'invalid_target_crop_id'),
            ('negative', {'mode': 'update', 'target_crop_id': -1}, 400, 'invalid_target_crop_id'),
            ('overflow_bigint', {'mode': 'update', 'target_crop_id': 2**63}, 400,
             'invalid_target_crop_id'),
            ('bool', {'mode': 'update', 'target_crop_id': True}, 400, 'invalid_target_crop_id'),
            ('string', {'mode': 'update', 'target_crop_id': str(self.kultur.id)}, 400,
             'invalid_target_crop_id'),
            ('no_link', {'mode': 'auto', 'target_crop_id': self.kultur.id,
                         'link_to_library': False, 'base_version': self.entry.version}, 409,
             'invalid_copy_confirmation'),
        ):
            with self.subTest(case=label):
                res = self.client.post(self._import_url(), payload, format='json')
                self.assertEqual(res.status_code, expected_status, res.data)
                self.assertEqual(res.data['code'], expected_code)

        from farm.services.public_crops import (
            PublicCropImportTargetError,
            import_public_crop_into_project,
        )

        with self.assertRaises(PublicCropImportTargetError) as ctx:
            import_public_crop_into_project(
                public_crop=self.entry,
                project=self.project,
                mode='update',
                target_crop_id=2**63,
                user=self.user,
            )
        self.assertEqual(ctx.exception.code, 'invalid_target_crop_id')

    def test_project_import_status_and_selection_import_prefer_matching_crop_level(self) -> None:
        detail = self.client.get(f'/openfarmplanner/api/public-crops/{self.entry.id}/')
        self.assertEqual(detail.status_code, status.HTTP_200_OK)
        self.assertEqual(detail.data['project_import_status']['crop_id'], self.kultur.id)

        selection_res = self.client.post(
            f'/openfarmplanner/api/public-crops/{self.entry.id}/import-selection/',
            {
                'expected_project_id': self.project.id,
                'decisions': [{
                    'public_crop_id': self.entry.id,
                    'base_version': self.entry.version,
                }],
            },
            format='json',
        )
        self.assertEqual(selection_res.status_code, status.HTTP_200_OK, selection_res.data)
        self.assertEqual(
            selection_res.data['entries'],
            [{'public_crop_id': self.entry.id, 'crop_id': self.kultur.id,
              'operation': 'unchanged'}],
        )


class PublicCropExpectedYieldPrecisionTest(DRFAPITestCase):
    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='yield_precision_admin',
            email='yield_precision_admin@example.com',
            password='password123',
            is_staff=True,
            is_superuser=True,
        )
        self.project = Project.objects.create(name='Yield Farm', slug='yield-farm-2837')
        ProjectMembership.objects.create(
            project=self.project, user=self.user, role=ProjectMembership.ROLE_ADMIN,
        )
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        self.species = CropSpecies.objects.create(name='Origanum vulgare')

    def test_publish_and_pull_preserve_three_decimal_expected_yield(self) -> None:
        from farm.services.public_crops import import_public_crop_into_project

        source_crop = Crop.objects.create(
            project=self.project,
            name='Oregano',
            crop_species=self.species,
            cultivation_types=['pre_cultivation'],
            growth_duration_days=90,
            harvest_method='per_plant',
            expected_yield=Decimal('0.012'),
        )
        entry = PublicCrop.objects.create(
            name='Oregano',
            crop_species=self.species,
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.user,
            source_project=self.project,
            source_project_crop=source_crop,
            cultivation_types=['pre_cultivation'],
            growth_duration_days=90,
            harvest_method='per_plant',
            expected_yield=Decimal('0.012'),
            original_language_code='de',
        )
        other_project = Project.objects.create(name='Herb farm', slug='herb-farm-2837')
        ProjectMembership.objects.create(user=self.user, project=other_project, role='admin')

        imported_crop, _ = import_public_crop_into_project(
            public_crop=entry, project=other_project, user=self.user,
        )
        self.assertEqual(imported_crop.expected_yield, Decimal('0.012'))

        # Library edit accepts 3 decimals and rejects 4 decimals.
        ok = self.client.patch(
            f'/openfarmplanner/api/public-crops/{entry.id}/',
            {'expected_yield': '0.004', 'base_version': entry.version},
            format='json',
        )
        self.assertIn(ok.status_code, (status.HTTP_200_OK, status.HTTP_202_ACCEPTED), ok.data)

        from farm.services.public_crops import update_public_crop_directly

        updated_entry = update_public_crop_directly(
            public_crop=entry,
            user=self.user,
            data={'expected_yield': Decimal('0.004')},
            base_version=entry.version,
        )
        self.assertEqual(updated_entry.expected_yield, Decimal('0.004'))
        pulled_crop, _ = import_public_crop_into_project(
            public_crop=updated_entry, project=other_project, mode='update', user=self.user,
        )
        self.assertEqual(pulled_crop.expected_yield, Decimal('0.004'))

        bad = self.client.patch(
            f'/openfarmplanner/api/public-crops/{updated_entry.id}/',
            {'expected_yield': '1.2345', 'base_version': updated_entry.version},
            format='json',
        )
        self.assertEqual(bad.status_code, status.HTTP_400_BAD_REQUEST)
        errors = bad.data.get('proposed_data', bad.data)
        self.assertIn('expected_yield', errors)
        self.assertEqual(errors['expected_yield'][0].code, 'max_decimal_places')
        self.assertIn('3', str(errors['expected_yield'][0]))

    def test_pre_migration_1_23_and_post_migration_1_230_produce_no_false_differences(self) -> None:
        from farm.models import PublicCropChangeProposal, PublicCropRevision
        from farm.services.public_crop_proposals import review_change_proposal
        from farm.services.public_crops import (
            _pinned_public_crop_changes,
            build_public_crop_changed_fields,
            build_public_crop_snapshot,
            has_pending_public_crop_update,
            public_crop_field_changes,
            public_update_local_changes,
            restore_public_crop_version,
            update_public_crop_directly,
        )

        entry = PublicCrop.objects.create(
            name='Oregano',
            crop_species=self.species,
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.user,
            cultivation_types=['pre_cultivation'],
            growth_duration_days=90,
            harvest_method='per_plant',
            expected_yield=Decimal('1.230'),
            original_language_code='de',
            version=2,
        )
        post_snapshot = build_public_crop_snapshot(entry)
        pre_snapshot = {**post_snapshot, 'expected_yield': '1.23'}
        PublicCropRevision.objects.create(
            public_crop=entry,
            version=1,
            action=PublicCropRevision.ACTION_CREATED,
            snapshot=pre_snapshot,
            created_by=self.user,
        )
        PublicCropRevision.objects.create(
            public_crop=entry,
            version=2,
            action=PublicCropRevision.ACTION_UPDATED,
            snapshot=post_snapshot,
            created_by=self.user,
        )

        # 1. Revision history diff sees no change between '1.23' and '1.230'.
        self.assertEqual(
            build_public_crop_changed_fields(
                previous_snapshot=pre_snapshot,
                current_snapshot=post_snapshot,
            ),
            [],
        )

        # 2. Linked crop at v1 with 1.23 sees no false pending update, override, or pin change.
        linked = Crop.objects.create(
            project=self.project,
            name='Oregano',
            crop_species=self.species,
            source_public_crop=entry,
            source_public_version=1,
            is_modified_from_source=True,
            cultivation_types=['pre_cultivation'],
            growth_duration_days=90,
            harvest_method='per_plant',
            expected_yield=Decimal('1.23'),
        )
        self.assertEqual(public_crop_field_changes(linked, entry), [])
        self.assertFalse(has_pending_public_crop_update(linked))
        self.assertNotIn('expected_yield', public_update_local_changes(linked, entry))

        Crop.objects.filter(pk=linked.pk).update(library_pinned_fields=['expected_yield'])
        linked.refresh_from_db()
        self.assertEqual(_pinned_public_crop_changes(linked, entry), [])

        # 3. Editing with Decimal('1.23') against stored Decimal('1.230') is a no-op.
        version_before = entry.version
        update_public_crop_directly(
            public_crop=entry,
            user=self.user,
            data={'expected_yield': Decimal('1.23')},
            base_version=entry.version,
        )
        entry.refresh_from_db()
        self.assertEqual(entry.version, version_before)

        # 4. Pre-migration proposal base_state ('1.23') matches current entry
        # ('1.230') without conflict.
        proposal = PublicCropChangeProposal.objects.create(
            public_crop=entry,
            kind=PublicCropChangeProposal.KIND_EDIT,
            status=PublicCropChangeProposal.STATUS_PENDING,
            proposed_by=self.user,
            base_version=1,
            proposed_data={'expected_yield': '1.50'},
            base_state={
                'crop_species': self.species.id,
                'status': PublicCrop.STATUS_PUBLISHED,
                'fields': {
                    'harvest_method': {
                        'value': 'per_plant',
                        'effective': 'per_plant',
                        'inherited': False,
                    },
                    'expected_yield': {
                        'value': '1.23',
                        'effective': '1.23',
                        'inherited': False,
                    },
                },
            },
        )
        review = review_change_proposal(proposal)
        self.assertEqual(len(review.groups), 1)
        self.assertEqual(review.groups[0].status, 'apply')

        # 5. Restoring a pre-migration revision whose only difference is '1.23' vs '1.230'
        # does not record expected_yield as changed.
        entry.growth_duration_days = 95
        entry.version = 3
        entry.save(update_fields=['growth_duration_pre_cultivation_days', 'version'])
        PublicCropRevision.objects.create(
            public_crop=entry,
            version=3,
            action=PublicCropRevision.ACTION_UPDATED,
            snapshot=build_public_crop_snapshot(entry),
            created_by=self.user,
        )
        restored = restore_public_crop_version(
            public_crop=entry, user=self.user, version=1, base_version=3,
        )
        latest_rev = restored.revisions.order_by('-version').first()
        self.assertIsNotNone(latest_rev)
        changed_names = [item['field'] for item in latest_rev.changed_fields]
        self.assertEqual(changed_names, ['growth_duration_pre_cultivation_days'])





class PublicCropStatusActionVisibilityApiTest(DRFAPITestCase):
    """Status actions must not reveal unpublished entries of other users (#3035)."""

    ACTIONS = (
        ('delete', ''),
        ('post', 'remove/'),
        ('post', 'relink-species/'),
        ('post', 'restore/'),
        ('post', 'hard-delete/'),
    )

    def setUp(self) -> None:
        self.contributor, self.outsider, self.moderator = (
            User.objects.create_user(
                username=name, email=f'{name}@example.com', password='testpass', is_active=True,
            )
            for name in ('visibility-contributor', 'visibility-outsider', 'visibility-moderator')
        )
        grant_public_library_moderator_access(self.moderator)
        self.species = CropSpecies.objects.create(name='Visibility bean')
        self.target_species = CropSpecies.objects.create(name='Visibility runner bean')

    def _entry(
        self, entry_status: str, *, species: CropSpecies | None = None, variety: str = '',
    ) -> PublicCrop:
        return PublicCrop.objects.create(
            name='Visibility bean',
            variety=variety or entry_status,
            status=entry_status,
            crop_species=species or self.species,
            created_by=self.contributor,
        )

    def _request(
        self, user: User, method: str, pk: int | str, suffix: str, data: dict | None = None,
    ):
        self.client.force_authenticate(user=user)
        return getattr(self.client, method)(
            f'/openfarmplanner/api/public-crops/{pk}/{suffix}', data or {}, format='json',
        )

    def _hidden_entries(self) -> list[PublicCrop]:
        rejected = CropSpecies.objects.create(
            name='Rejected visibility bean', status=CropSpecies.STATUS_REJECTED,
        )
        return [
            self._entry(PublicCrop.STATUS_DRAFT),
            self._entry(PublicCrop.STATUS_WITHDRAWN),
            self._entry(PublicCrop.STATUS_REMOVED),
            self._entry(PublicCrop.STATUS_PUBLISHED, species=rejected),
        ]

    def test_hidden_entry_answers_like_a_missing_id(self) -> None:
        entries = self._hidden_entries()
        missing_id = entries[-1].id + 1000

        for method, suffix in self.ACTIONS:
            missing = self._request(self.outsider, method, missing_id, suffix)
            self.assertEqual(missing.status_code, status.HTTP_404_NOT_FOUND)
            for entry in entries:
                with self.subTest(method=method, suffix=suffix, entry=entry.variety):
                    hidden = self._request(self.outsider, method, entry.id, suffix)

                    self.assertEqual(hidden.status_code, missing.status_code)
                    self.assertEqual(hidden.json(), missing.json())
        self.assertEqual(
            PublicCrop.objects.filter(pk__in=[entry.id for entry in entries]).count(),
            len(entries),
        )

    def test_hidden_entry_relink_never_names_the_current_version(self) -> None:
        for entry in self._hidden_entries():
            with self.subTest(entry=entry.variety):
                response = self._request(
                    self.outsider, 'post', entry.id, 'relink-species/',
                    {'crop_species': self.target_species.id, 'base_version': entry.version + 1},
                )

                self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)
                self.assertNotIn('current_version', response.json())

    def test_published_entry_relink_is_forbidden_before_the_version_check(self) -> None:
        entry = self._entry(PublicCrop.STATUS_PUBLISHED)

        for user in (self.outsider, self.contributor):
            with self.subTest(user=user.username):
                response = self._request(
                    user, 'post', entry.id, 'relink-species/',
                    {'crop_species': self.target_species.id, 'base_version': entry.version + 1},
                )

                self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
                self.assertEqual(response.json()['code'], 'moderator_required')
                self.assertNotIn('current_version', response.json())

    def test_published_entry_stays_forbidden_for_an_unpermitted_user(self) -> None:
        entry = self._entry(PublicCrop.STATUS_PUBLISHED)

        for method, suffix in self.ACTIONS:
            if suffix == 'relink-species/':
                continue
            with self.subTest(method=method, suffix=suffix):
                response = self._request(self.outsider, method, entry.id, suffix)

                self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_contributor_still_reaches_their_own_hidden_entry(self) -> None:
        entry = self._entry(PublicCrop.STATUS_WITHDRAWN)

        for method, suffix in (('delete', ''), ('post', 'restore/'), ('post', 'hard-delete/')):
            with self.subTest(method=method, suffix=suffix):
                response = self._request(self.contributor, method, entry.id, suffix)

                self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        relink = self._request(
            self.contributor, 'post', entry.id, 'relink-species/',
            {'crop_species': self.target_species.id},
        )
        remove = self._request(self.contributor, 'post', entry.id, 'remove/')

        self.assertEqual(relink.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(remove.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(remove.json()['code'], 'invalid_status_transition')

    def test_moderator_still_reaches_a_hidden_entry(self) -> None:
        entry = self._entry(PublicCrop.STATUS_REMOVED)

        relink = self._request(
            self.moderator, 'post', entry.id, 'relink-species/',
            {'crop_species': self.target_species.id, 'base_version': entry.version + 1},
        )
        restore = self._request(self.moderator, 'post', entry.id, 'restore/')

        self.assertEqual(relink.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(relink.json()['current_version'], entry.version)
        self.assertEqual(restore.status_code, status.HTTP_200_OK)

    def test_non_numeric_id_returns_404(self) -> None:
        missing = self._request(self.outsider, 'post', 99999999, 'remove/')
        for method, suffix in self.ACTIONS:
            with self.subTest(method=method, suffix=suffix):
                response = self._request(self.outsider, method, 'abc', suffix)
                self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)
                self.assertEqual(response.json(), missing.json())
