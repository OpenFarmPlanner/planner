from typing import Any, ClassVar

import pytest
from django.apps.registry import Apps

from farm.tests.migration_base import MigrationTestBase

FROM = [('farm', '0240_move_outdated_harvest_tasks')]
TO = [('farm', '0242_assign_public_crop_growth_durations')]
ALIAS = 'growth_duration_days'
PRE = 'growth_duration_pre_cultivation_days'
DIRECT = 'growth_duration_direct_sowing_days'
TYPE_PINS = ['cultivation_type', 'cultivation_types']
SOWN = (['direct_sowing'], 'direct_sowing')
PLANTED = (['pre_cultivation'], 'pre_cultivation')
SOWN_FIRST = (['direct_sowing', 'pre_cultivation'], 'direct_sowing')
PLANTED_FIRST = (['pre_cultivation', 'direct_sowing'], 'pre_cultivation')
NO_TYPES: tuple[list[str], str] = ([], '')
SOURCES = {'status': 'curated', 'protected': True, 'sources': [{'title': 'Trial'}]}


def _types(value: tuple[list[str], str]) -> dict[str, Any]:
    return {'cultivation_types': value[0], 'cultivation_type': value[1]}


class _Seed:
    """Entries with one duration and crops with two, as they were before the migration."""

    def __init__(self, apps: Apps) -> None:
        self.apps = apps

    def model(self, name: str) -> Any:
        return self.apps.get_model('farm', name)

    def species(self, name: str) -> int:
        return self.apps.get_model('crops', 'CropSpecies').objects.create(
            name=name, name_normalized=name.lower(), status='published',
        ).pk

    def entry(
        self, name: str, types: tuple[list[str], str], days: int | None, *,
        baseline: int | None = None, **values: Any,
    ) -> Any:
        """A published entry; ``baseline`` is the duration of its version 1, now version 2."""
        variety = values.get('variety', '')
        species = values.pop('species', None) or self.species(name)
        entry = self.model('PublicCrop').objects.create(
            name=name, name_normalized=name.lower(), variety_normalized=variety.lower(),
            crop_species_id=species, status='published', version=1 if baseline is None else 2,
            growth_duration_days=days, **_types(types), **values,
        )
        for version, duration in enumerate(
            [days] if baseline is None else [baseline, days], start=1,
        ):
            self.model('PublicCropRevision').objects.create(
                public_crop=entry, version=version, changed_fields=[], snapshot={
                    'name': name, 'variety': variety, ALIAS: duration, **_types(types),
                },
            )
        return entry

    def crop(
        self, entry: Any, types: tuple[list[str], str], planted: int | None, sown: int | None,
        **values: Any,
    ) -> int:
        Crop = self.model('Crop')
        projects = self.model('Project').objects
        kultur = Crop.objects.filter(pk=values.get('general_crop_id')).first()
        project = kultur.project if kultur else projects.create(
            name='Library', slug=f'library-{projects.count()}',
        )
        return Crop.objects.create(
            project=project, name=entry.name, name_normalized=entry.name.lower(),
            variety=entry.variety, variety_normalized=entry.variety_normalized or None,
            crop_species_id=entry.crop_species_id, source_public_crop_id=entry.pk,
            source_public_version=1, origin_type='imported',
            **_types(types), **{PRE: planted, DIRECT: sown}, **values,
        ).pk


@pytest.mark.django_db
class TestPublicCropGrowthDurationsMigration(MigrationTestBase):
    """An entry's one duration, its sources and the pins on it go to one type (#3500)."""

    migrate_from: ClassVar = FROM
    migrate_to: ClassVar = TO

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        seed = _Seed(apps)
        sources = {ALIAS: SOURCES, 'notes': SOURCES}
        beet = seed.species('Beet')
        sown = seed.entry('Sown', SOWN, 66, field_provenance=sources)
        planted = seed.entry('Planted', PLANTED, 52, field_provenance=sources)
        both = seed.entry('Sown first', SOWN_FIRST, 60)
        cls.durations = {
            sown.pk: (None, 66),
            planted.pk: (52, None),
            both.pk: (None, 60),
            seed.entry('Planted first', PLANTED_FIRST, 50).pk: (50, None),
            seed.entry('Without types', NO_TYPES, 40).pk: (40, None),
            seed.entry('Without duration', SOWN, None).pk: (None, None),
            seed.entry('Beet', SOWN, None, species=beet).pk: (None, None),
            seed.entry('Beet', NO_TYPES, 70, species=beet, variety='Red').pk: (None, 70),
        }
        cls.provenance = {
            sown.pk: {DIRECT: SOURCES, 'notes': SOURCES},
            planted.pk: {PRE: SOURCES, 'notes': SOURCES},
        }
        cls.pins = {
            seed.crop(sown, SOWN, None, 70, library_pinned_fields=[ALIAS, 'notes']):
                [DIRECT, 'notes'],
            seed.crop(planted, PLANTED, 50, None, library_pinned_fields=[ALIAS]): [PRE],
            # The pin kept the value the entry was compared with, its default type's.
            seed.crop(both, PLANTED_FIRST, 50, 62, library_pinned_fields=[ALIAS]): [DIRECT],
            seed.crop(both, PLANTED, 50, None, library_pinned_fields=[ALIAS]): [PRE],
            seed.crop(both, SOWN_FIRST, 50, 62, library_pinned_fields=['notes']): ['notes'],
        }
        cls.updated_at = dict(apps.get_model('farm', 'Crop').objects.values_list(
            'pk', 'updated_at',
        ))

    def test_each_value_belongs_to_one_type(self) -> None:
        PublicCrop = self.new_apps.get_model('farm', 'PublicCrop')
        stored = {
            pk: tuple(durations)
            for pk, *durations in PublicCrop.objects.values_list('pk', PRE, DIRECT)
        }

        assert {pk: stored[pk] for pk in self.durations} == self.durations
        for pk, provenance in self.provenance.items():
            assert PublicCrop.objects.get(pk=pk).field_provenance == provenance

    def test_a_pin_protects_the_value_it_was_set_for(self) -> None:
        crops = self.new_apps.get_model('farm', 'Crop').objects.filter(pk__in=self.pins)

        assert dict(crops.values_list('pk', 'library_pinned_fields')) == self.pins
        assert {crop.pk: crop.updated_at for crop in crops} == self.updated_at


@pytest.mark.django_db
class TestLinkedCropsAfterTheMigration(MigrationTestBase):
    """No linked crop gets a difference or an update it did not have before."""

    migrate_from: ClassVar = FROM
    migrate_to: ClassVar = None

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        seed = _Seed(apps)
        leek = seed.species('Leek')
        sown = seed.entry('Sown', SOWN, 66)
        both = seed.entry('Sown first', SOWN_FIRST, 66)
        planted = seed.entry('Planted', PLANTED, 52)
        changed = seed.entry('Changed', PLANTED, 48, baseline=52)
        changed_sown = seed.entry('Changed sown', SOWN, 60, baseline=66)
        general = seed.entry('Leek', SOWN, None, species=leek)
        variety = seed.entry('Leek', NO_TYPES, 70, species=leek, variety='Blue')
        kultur = seed.crop(general, SOWN, None, None)
        same = {
            seed.crop(sown, SOWN, None, 66),
            seed.crop(both, SOWN_FIRST, None, 66),
            seed.crop(planted, PLANTED, 52, None),
            kultur,
            seed.crop(variety, NO_TYPES, None, 70, general_crop_id=kultur),
            seed.crop(planted, PLANTED, 50, None, library_pinned_fields=[ALIAS]),
            seed.crop(changed_sown, SOWN, None, 66, library_pinned_fields=[ALIAS]),
            # Kept as another cultivation type on purpose: the durations are not comparable.
            seed.crop(sown, PLANTED, 52, None, library_pinned_fields=TYPE_PINS),
        }
        cls.differences = {
            **{pk: {} for pk in same},
            seed.crop(seed.entry('Without types', NO_TYPES, 40), PLANTED, 40, None): {
                'cultivation_types': (PLANTED[0], []), 'cultivation_type': (PLANTED[1], ''),
            },
            seed.crop(planted, PLANTED, 50, None, is_modified_from_source=True): {PRE: (50, 52)},
            seed.crop(changed, PLANTED, 52, None): {PRE: (52, 48)},
            seed.crop(changed_sown, SOWN, None, 66): {DIRECT: (66, 60)},
        }
        cls.updates = {
            pk for pk, fields in cls.differences.items() if fields
            and (52, 48) in fields.values() or (66, 60) in fields.values()
        }
        # Entered since crops have two durations: only the sync dialog offers to share it.
        cls.second_value = seed.crop(both, SOWN_FIRST, 52, 66)
        user = apps.get_model('auth', 'User').objects.create(username='proposer', email='p@x.test')
        Proposal = seed.model('PublicCropChangeProposal')

        def proposal(entry: Any, **data: Any) -> int:
            stored = {
                **_types((entry.cultivation_types, entry.cultivation_type)), ALIAS: 66,
                'seed_rate_by_cultivation': None, 'propagation_duration_days': None,
            }
            unset = {'inherited_from': None, 'inherited_version': None}
            return Proposal.objects.create(
                public_crop=entry, proposed_by=user, kind='edit', status='pending',
                proposed_data=data, base_version=1, base_state={
                    'crop_species': entry.crop_species_id, 'status': 'published',
                    'fields': {
                        field: {'value': stored[field], 'effective': stored[field], **unset}
                        for field in (data if len(data) == 1 else stored)
                    },
                },
            ).pk

        own = seed.entry('Proposed', SOWN, 66)
        moved = seed.entry('Moved', PLANTED, 66)
        cls.proposals = {
            proposal(own, **{ALIAS: 70}): (None, 70),
            proposal(moved, **{ALIAS: 80}, **_types(SOWN)): (66, 80),
        }

    def test_differences_and_updates_stay_as_they_were(self) -> None:
        from farm.models import Crop
        from farm.services.public_crops import (
            has_pending_public_crop_update,
            public_crop_field_changes,
        )

        found = {}
        for crop in Crop.objects.filter(pk__in=self.differences):
            changes = public_crop_field_changes(crop, crop.source_public_crop)
            found[crop.pk] = {field: (local, public) for field, local, public in changes}
            assert has_pending_public_crop_update(crop) == (crop.pk in self.updates), crop
        assert found == self.differences

    def test_a_second_value_is_no_update(self) -> None:
        from farm.models import Crop
        from farm.services.public_crops import (
            has_pending_public_crop_update,
            public_crop_field_changes,
        )

        crop = Crop.objects.get(pk=self.second_value)

        assert public_crop_field_changes(crop, crop.source_public_crop) == [(PRE, 52, None)]
        assert not has_pending_public_crop_update(crop)
        assert not crop.is_modified_from_source

    def test_open_proposals_keep_their_meaning(self) -> None:
        from django.contrib.auth import get_user_model

        from crops.permissions import grant_public_library_moderator_access
        from farm.models import PublicCropChangeProposal
        from farm.services.public_crop_proposals import approve_change_proposal

        moderator = get_user_model().objects.create_user(username='moderator', password='x')
        grant_public_library_moderator_access(moderator)
        for pk, durations in self.proposals.items():
            proposal = PublicCropChangeProposal.objects.get(pk=pk)
            approve_change_proposal(
                public_crop=proposal.public_crop, proposal_id=pk, user=moderator,
                expected_version=1, expected_proposal_updated_at=proposal.updated_at.isoformat(),
            )
            entry = type(proposal.public_crop).objects.get(pk=proposal.public_crop_id)
            assert (getattr(entry, PRE), getattr(entry, DIRECT)) == durations
            assert entry.growth_duration_days == proposal.proposed_data[DIRECT]


@pytest.mark.django_db(transaction=True)
class TestPublicCropGrowthDurationsMigrationReverse(MigrationTestBase):
    """Going back keeps the default type's duration, else the only one there is."""

    migrate_from: ClassVar = TO
    migrate_to: ClassVar = FROM

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        seed = _Seed(apps)
        PublicCrop = seed.model('PublicCrop')
        rows = (
            (SOWN_FIRST, 52, 66, 66), (PLANTED_FIRST, 52, 66, 52), (PLANTED_FIRST, None, 66, 66),
            (SOWN_FIRST, 52, None, 52), (SOWN, None, 66, 66),
        )
        cls.expected = {
            PublicCrop.objects.create(
                name=f'Entry {number}', name_normalized=f'entry {number}', version=1,
                field_provenance={DIRECT: SOURCES}, **{PRE: planted, DIRECT: sown},
                **_types(types),
            ).pk: single
            for number, (types, planted, sown, single) in enumerate(rows)
        }
        entry = PublicCrop.objects.first()
        cls.crop_id = seed.crop(entry, SOWN_FIRST, 50, 60, library_pinned_fields=[DIRECT, PRE])

    def test_one_duration_per_entry_remains(self) -> None:
        PublicCrop = self.new_apps.get_model('farm', 'PublicCrop')
        entries = PublicCrop.objects.filter(pk__in=self.expected)

        assert dict(entries.values_list('pk', ALIAS)) == self.expected
        assert all(entry.field_provenance == {ALIAS: SOURCES} for entry in entries)
        crop = self.new_apps.get_model('farm', 'Crop').objects.get(pk=self.crop_id)
        assert crop.library_pinned_fields == [ALIAS]
