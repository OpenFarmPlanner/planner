from django.contrib.auth import get_user_model
from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework import status
from rest_framework.response import Response
from rest_framework.test import APIClient
from rest_framework.test import APITestCase as DRFAPITestCase

from accounts.guest_demo import create_guest_demo_session
from accounts.models import UserProjectSettings
from crops.models import CropSpecies, CropSpeciesTranslation, PublicLibraryModeratorRequest
from crops.permissions import grant_public_library_moderator_access
from farm.models import PublicCrop
from notifications.models import Notification

User = get_user_model()


class CropViewSetTest(DRFAPITestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            username='crops-user', email='crops@example.com', password='testpass', is_active=True,
        )
        self.published = PublicCrop.objects.create(
            name='Lettuce', variety='Bijella', status=PublicCrop.STATUS_PUBLISHED,
            version=1, created_by=self.user,
        )
        self.draft = PublicCrop.objects.create(
            name='Carrot', variety='Nantes', status='draft', version=1, created_by=self.user,
        )

    @staticmethod
    def species_approval_payload(
        *, german_name: str = 'Baumzwiebel', english_name: str = 'Tree onion', review_note: str = '',
    ) -> dict:
        return {
            'review_note': review_note,
            'translations': [
                {'language_code': 'de', 'common_name': german_name},
                {'language_code': 'en', 'common_name': english_name},
                {'language_code': 'fr', 'common_name': f'{english_name} (fr)'},
                {'language_code': 'es', 'common_name': f'{english_name} (es)'},
            ],
        }

    def test_requires_authentication(self):
        response = self.client.get('/openfarmplanner/api/crop-library/')
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_lists_only_published_crops(self):
        self.client.force_authenticate(user=self.user)
        response = self.client.get('/openfarmplanner/api/crop-library/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        names = [item['name'] for item in response.data['results']]
        self.assertIn('Lettuce', names)
        self.assertNotIn('Carrot', names)

    def test_filters_by_free_text_query(self):
        self.client.force_authenticate(user=self.user)
        response = self.client.get('/openfarmplanner/api/crop-library/', {'q': 'lett'})

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(response.data['results']), 1)
        self.assertEqual(response.data['results'][0]['name'], 'Lettuce')

    def test_retrieves_a_single_published_crop(self):
        self.client.force_authenticate(user=self.user)
        response = self.client.get(f'/openfarmplanner/api/crop-library/{self.published.id}/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['name'], 'Lettuce')
        self.assertEqual(response.data['variety'], 'Bijella')
        # Provenance fields are project-scoped and must not leak into the
        # crop-library-facing serializer.
        self.assertNotIn('source_project', response.data)
        self.assertNotIn('source_project_crop', response.data)

    def test_retrieving_an_unpublished_crop_404s(self):
        self.client.force_authenticate(user=self.user)
        response = self.client.get(f'/openfarmplanner/api/crop-library/{self.draft.id}/')

        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)

    def test_library_api_exposes_the_perennial_window_and_zero_delay(self) -> None:
        self.published.life_cycle = 'perennial'
        self.published.recommended_planning_type = 'perennial'
        self.published.annual_harvest_window = '12-15/02-29'
        self.published.first_harvest_delay_years = 0
        self.published.save()
        self.client.force_authenticate(user=self.user)
        response = self.client.get(f'/openfarmplanner/api/crop-library/{self.published.id}/')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['annual_harvest_window'], '12-15/02-29')
        self.assertEqual(response.data['first_harvest_delay_years'], 0)

    def test_retrieving_crop_under_rejected_species_404s(self):
        rejected_species = CropSpecies.objects.create(
            name='Rejected bean', status=CropSpecies.STATUS_REJECTED,
        )
        rejected_crop = PublicCrop.objects.create(
            name='Rejected bean', variety='Test', status=PublicCrop.STATUS_PUBLISHED,
            version=1, created_by=self.user, crop_species=rejected_species,
        )
        self.client.force_authenticate(user=self.user)

        response = self.client.get(f'/openfarmplanner/api/crop-library/{rejected_crop.id}/')

        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)

    def test_match_finds_an_exact_normalized_match(self):
        self.client.force_authenticate(user=self.user)
        response = self.client.get('/openfarmplanner/api/crop-library/match/', {'name': 'lettuce', 'variety': 'bijella'})

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(response.data['exists'])
        self.assertEqual(response.data['crop']['id'], self.published.id)

    def test_match_reports_no_match(self):
        self.client.force_authenticate(user=self.user)
        response = self.client.get('/openfarmplanner/api/crop-library/match/', {'name': 'Kohlrabi', 'variety': 'Superschmelz'})

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertFalse(response.data['exists'])
        self.assertIsNone(response.data['crop'])

    def test_write_methods_are_not_allowed(self):
        self.client.force_authenticate(user=self.user)
        response = self.client.post('/openfarmplanner/api/crop-library/', {'name': 'X', 'variety': 'Y'})

        self.assertEqual(response.status_code, status.HTTP_405_METHOD_NOT_ALLOWED)

    def test_lists_official_crop_species(self):
        CropSpecies.objects.create(name='Draft species', status=CropSpecies.STATUS_PROPOSED)
        self.client.force_authenticate(user=self.user)

        response = self.client.get('/openfarmplanner/api/crop-species/', {'q': 'tom'})

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        names = [item['name'] for item in response.data['results']]
        self.assertEqual(names, ['Tomate'])
        self.assertNotIn('Draft species', names)

    def test_species_search_finds_plural_english_bean_query(self):
        self.client.force_authenticate(user=self.user)

        response = self.client.get('/openfarmplanner/api/crop-species/', {'q': 'beans'})

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        names = {item['name'] for item in response.data['results']}
        self.assertNotIn('Bohne', names)
        self.assertIn('Ackerbohne', names)
        self.assertIn('Buschbohne', names)
        self.assertIn('Stangenbohne', names)

    def test_species_search_finds_regional_alias(self):
        """A regional name resolves to the canonical species instead of nothing."""
        self.client.force_authenticate(user=self.user)

        for query, expected_name in (
            ('Erdapfel', 'Kartoffel'),
            ('Karfiol', 'Karfiol'),
            ('Blumenkohl', 'Karfiol'),
            ('Porree', 'Lauch'),
            ('Paradeiser', 'Tomate'),
            ('Vogerlsalat', 'Feldsalat'),
        ):
            with self.subTest(query=query):
                response = self.client.get('/openfarmplanner/api/crop-species/', {'q': query})

                self.assertEqual(response.status_code, status.HTTP_200_OK)
                names = {item['name'] for item in response.data['results']}
                self.assertIn(expected_name, names)
                self.assertNotIn(query, names - {expected_name})

    def test_ambiguous_alias_offers_every_candidate_species(self):
        """Peperoni and Fisolen name several crops; the search must not pick one."""
        self.client.force_authenticate(user=self.user)

        pepper_response = self.client.get('/openfarmplanner/api/crop-species/', {'q': 'Peperoni'})
        bean_response = self.client.get('/openfarmplanner/api/crop-species/', {'q': 'Fisolen'})

        pepper_names = {item['name'] for item in pepper_response.data['results']}
        bean_names = {item['name'] for item in bean_response.data['results']}
        self.assertIn('Paprika', pepper_names)
        self.assertIn('Chili', pepper_names)
        self.assertIn('Pfefferoni', pepper_names)
        self.assertIn('Buschbohne', bean_names)
        self.assertIn('Stangenbohne', bean_names)
        self.assertIn('Grüne Bohne', bean_names)

    def test_functionally_distinct_crops_stay_separate_species(self):
        """Own species, not aliases: they differ in cultivation and harvest."""
        self.client.force_authenticate(user=self.user)

        response = self.client.get('/openfarmplanner/api/crop-species/', {'page_size': 1000})

        names = {item['name'] for item in response.data['results']}
        self.assertIn('Pfefferoni', names)
        self.assertIn('Puntarelle', names)
        self.assertIn('Radicchio', names)
        self.assertIn('Schnittkohl', names)
        self.assertIn('Zuckererbse', names)

    def test_alias_search_exposes_the_matched_name_to_the_ui(self):
        """`search_names` is what lets the picker label a hit "Kartoffel (Erdapfel)"."""
        self.client.force_authenticate(user=self.user)

        response = self.client.get('/openfarmplanner/api/crop-species/', {'q': 'Erdapfel'})

        potato = next(
            item for item in response.data['results'] if item['name'] == 'Kartoffel'
        )
        self.assertIn('Erdapfel', potato['search_names'])

    def test_species_search_tolerates_a_typo(self):
        """A single-letter typo in a longer name still finds it via fuzzy similarity."""
        self.client.force_authenticate(user=self.user)
        typo_target = CropSpecies.objects.create(name='Fleischtomate', status=CropSpecies.STATUS_PUBLISHED)
        CropSpeciesTranslation.objects.create(species=typo_target, language_code='de', common_name='Fleischtomate')

        response = self.client.get('/openfarmplanner/api/crop-species/', {'q': 'Fleichtomate'})

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        names = [item['name'] for item in response.data['results']]
        self.assertIn('Fleischtomate', names)

    def test_species_search_orders_exact_then_prefix_then_similarity(self):
        self.client.force_authenticate(user=self.user)
        exact = CropSpecies.objects.create(name='Zwiebeltest', status=CropSpecies.STATUS_PUBLISHED)
        CropSpeciesTranslation.objects.create(species=exact, language_code='de', common_name='Zwiebeltest')
        prefix = CropSpecies.objects.create(name='Zwiebeltestsorte', status=CropSpecies.STATUS_PUBLISHED)
        CropSpeciesTranslation.objects.create(species=prefix, language_code='de', common_name='Zwiebeltestsorte')
        # Not a substring/prefix of the query (extra "s"), only similar to it.
        similar = CropSpecies.objects.create(name='Zwiebeltesst', status=CropSpecies.STATUS_PUBLISHED)
        CropSpeciesTranslation.objects.create(species=similar, language_code='de', common_name='Zwiebeltesst')

        response = self.client.get('/openfarmplanner/api/crop-species/', {'q': 'Zwiebeltest'})

        # Exact, then prefix, then fuzzy-similarity matches — a real but
        # unrelated species ("Zwiebel") may still rank behind them by
        # similarity alone (it's not part of this test's scoped assertion).
        names = [item['name'] for item in response.data['results']]
        self.assertEqual(names[:3], ['Zwiebeltest', 'Zwiebeltestsorte', 'Zwiebeltesst'])

    @staticmethod
    def _search_matches(response, species_ids: set[int]) -> list[tuple[str, dict | None]]:
        return [
            (item['name'], item['search_match'])
            for item in response.data['results']
            if item['id'] in species_ids
        ]

    def test_species_search_ranks_name_then_synonym_then_fuzzy_and_reports_why(self):
        self.client.force_authenticate(user=self.user)
        created: dict[str, CropSpecies] = {}
        for name, synonyms in (
            ('Zaunrübe', []),
            ('Zaunrübenkraut', []),
            ('Gichtrübe', ['Zaunrübe']),
            ('Zaunrüde', []),
        ):
            species = CropSpecies.objects.create(name=name, status=CropSpecies.STATUS_PUBLISHED)
            CropSpeciesTranslation.objects.create(
                species=species, language_code='de', common_name=name, synonyms=synonyms,
            )
            created[name] = species

        response = self.client.get(
            '/openfarmplanner/api/crop-species/', {'q': 'Zaunrübe', 'language': 'de'},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        # An exact synonym hit still ranks behind a partial hit on an official
        # name: the name is what users recognise, the synonym only explains.
        self.assertEqual(
            self._search_matches(response, {species.id for species in created.values()}),
            [
                ('Zaunrübe', {'source': 'name', 'synonym': ''}),
                ('Zaunrübenkraut', {'source': 'name', 'synonym': ''}),
                ('Gichtrübe', {'source': 'synonym', 'synonym': 'Zaunrübe'}),
                ('Zaunrüde', {'source': 'fuzzy', 'synonym': ''}),
            ],
        )

    def test_exact_synonyms_survive_the_cap_on_partial_display_names(self):
        self.client.force_authenticate(user=self.user)
        url = '/openfarmplanner/api/crop-species/'
        for language, query, official_name in (
            ('it', 'Cavolo di Milano Campione', 'Cavolo verza campione'),
            ('it', 'Spinacio di Giava Campione', 'Spinacio di Suriname campione'),
            ('pt', 'Tomate de carne Exemplo', 'Tomate carnudo amostra'),
        ):
            with self.subTest(language=language, query=query):
                for index in range(24):
                    species = CropSpecies.objects.create(name=f'{query} partial {index:02}')
                    CropSpeciesTranslation.objects.create(
                        species=species, language_code=language,
                        common_name=f'{query} extra {index:02}',
                    )

                official = CropSpecies.objects.create(name=f'{query} official')
                CropSpeciesTranslation.objects.create(
                    species=official, language_code=language, common_name=query,
                )
                aliases = []
                for label in (official_name, f'{official_name} alternativo'):
                    alias = CropSpecies.objects.create(name=f'{query} alias {label}')
                    CropSpeciesTranslation.objects.create(
                        species=alias, language_code=language, common_name=label, synonyms=[query],
                    )
                    aliases.append((alias, label))

                for page_size, expected_count in ((500, 20), (3, 3)):
                    response = self.client.get(url, {
                        'q': query, 'language': language, 'page_size': page_size,
                    })
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual(response.data['count'], expected_count)
                    self.assertIsNone(response.data['next'])
                    rows = response.data['results']
                    self.assertEqual(len(rows), expected_count)
                    self.assertEqual(rows[0]['id'], official.pk)
                    self.assertEqual(rows[0]['search_match'], {'source': 'name', 'synonym': ''})
                    for alias, label in aliases:
                        matched = next((row for row in rows if row['id'] == alias.pk), None)
                        self.assertIsNotNone(matched, f'{query}, missing {label}, cap {page_size}')
                        self.assertEqual(matched['display_name'], label)
                        self.assertEqual(matched['search_match'], {
                            'source': 'synonym', 'synonym': query,
                        })

    def test_species_search_reports_the_synonym_behind_a_partial_query(self):
        """"Porr" finds Lauch through its synonym "Porree", ahead of the merely
        similar "Portulak" — the case the publishing wizard must explain."""
        self.client.force_authenticate(user=self.user)
        leek = CropSpecies.objects.get(translations__common_name='Lauch')
        purslane = CropSpecies.objects.get(translations__common_name='Portulak')

        response = self.client.get(
            '/openfarmplanner/api/crop-species/', {'q': 'Porr', 'language': 'de'},
        )

        self.assertEqual(
            self._search_matches(response, {leek.id, purslane.id}),
            [
                (leek.name, {'source': 'synonym', 'synonym': 'Porree'}),
                (purslane.name, {'source': 'fuzzy', 'synonym': ''}),
            ],
        )

    def test_species_search_match_follows_the_request_language(self):
        """The official name is the one in the UI language; another
        language's common name counts as a synonym."""
        self.client.force_authenticate(user=self.user)
        leek = CropSpecies.objects.get(translations__common_name='Lauch')

        url = '/openfarmplanner/api/crop-species/'
        english = self.client.get(url, {'q': 'Leek', 'language': 'en'})
        german = self.client.get(url, {'q': 'Leek', 'language': 'de'})

        self.assertEqual(
            self._search_matches(english, {leek.id}),
            [(leek.name, {'source': 'name', 'synonym': ''})],
        )
        self.assertEqual(
            self._search_matches(german, {leek.id}),
            [(leek.name, {'source': 'synonym', 'synonym': 'Leek'})],
        )

    def test_species_search_reports_a_scientific_name_hit(self):
        self.client.force_authenticate(user=self.user)
        species = CropSpecies.objects.create(
            name='Testlauch', scientific_name='Allium testum', status=CropSpecies.STATUS_PUBLISHED,
        )
        CropSpeciesTranslation.objects.create(
            species=species, language_code='de', common_name='Testlauch',
        )

        response = self.client.get(
            '/openfarmplanner/api/crop-species/', {'q': 'testum', 'language': 'de'},
        )

        self.assertEqual(
            self._search_matches(response, {species.id}),
            [('Testlauch', {'source': 'botanical', 'synonym': ''})],
        )

    def test_species_list_without_query_has_no_search_match(self):
        self.client.force_authenticate(user=self.user)

        response = self.client.get('/openfarmplanner/api/crop-species/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(response.data['results'])
        self.assertTrue(all(item['search_match'] is None for item in response.data['results']))

    def test_species_search_drops_low_similarity_unrelated_results(self):
        """A minimum-similarity cutoff keeps irrelevant noise out of the results."""
        self.client.force_authenticate(user=self.user)

        response = self.client.get('/openfarmplanner/api/crop-species/', {'q': 'Xyzzyquuxfnord'})

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['results'], [])

    def test_species_search_uses_concrete_green_manure_species(self):
        self.client.force_authenticate(user=self.user)

        generic_response = self.client.get('/openfarmplanner/api/crop-species/', {'q': 'Gründüngung'})
        concrete_response = self.client.get('/openfarmplanner/api/crop-species/', {'q': 'Phacelia'})

        self.assertEqual(generic_response.status_code, status.HTTP_200_OK)
        self.assertEqual(concrete_response.status_code, status.HTTP_200_OK)
        self.assertNotIn('Gründüngung', [item['name'] for item in generic_response.data['results']])
        self.assertIn('Phacelia', [item['name'] for item in concrete_response.data['results']])

    def test_species_create_stores_a_proposal(self):
        self.client.force_authenticate(user=self.user)

        response = self.client.post(
            '/openfarmplanner/api/crop-species/',
            {'name': 'Tree onion', 'translations': [{'language_code': 'en', 'common_name': 'Tree onion'}]},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data['status'], CropSpecies.STATUS_PROPOSED)
        proposal = CropSpecies.objects.get(name='Tree onion')
        self.assertEqual(proposal.proposed_by, self.user)
        self.assertTrue(proposal.translations.filter(language_code='en', common_name='Tree onion').exists())

    def test_reproposing_a_rejected_name_revives_the_same_row_instead_of_failing(self):
        """`name_normalized` is unique, so a second row can never be created for
        a name a first proposal already claimed — even after that proposal was
        rejected and the row is (deliberately) never deleted. Rejecting was
        never meant to permanently squat the name, so re-proposing it exactly
        has to revive that row rather than raising a generic conflict nobody
        could act on."""
        rejected = CropSpecies.objects.create(
            name='Snake cucumber',
            status=CropSpecies.STATUS_REJECTED,
            proposed_by=self.user,
            reviewed_by=self.user,
            review_note='Duplicate of an existing species.',
        )
        self.client.force_authenticate(user=self.user)

        response = self.client.post(
            '/openfarmplanner/api/crop-species/',
            {'name': 'Snake cucumber', 'translations': [{'language_code': 'en', 'common_name': 'Snake cucumber'}]},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['id'], rejected.id)
        rejected.refresh_from_db()
        self.assertEqual(rejected.status, CropSpecies.STATUS_PROPOSED)
        self.assertEqual(rejected.proposed_by, self.user)
        self.assertIsNone(rejected.reviewed_by)
        self.assertIsNone(rejected.reviewed_at)
        self.assertEqual(rejected.review_note, '')
        self.assertEqual(CropSpecies.objects.filter(name_normalized=rejected.name_normalized).count(), 1)

    def test_reproposing_a_name_only_aliased_by_a_rejected_species_still_fails(self):
        """A name that merely *aliases* a different rejected species through a
        translation is a more ambiguous case — which row would it even
        revive? — so it keeps raising the normal validation error."""
        rejected = CropSpecies.objects.create(name='Zzz-Testfrucht-Kanonisch', status=CropSpecies.STATUS_REJECTED)
        CropSpeciesTranslation.objects.create(
            species=rejected, language_code='en', common_name='Zzz-Testfrucht-Alias',
        )
        self.client.force_authenticate(user=self.user)

        response = self.client.post('/openfarmplanner/api/crop-species/', {'name': 'Zzz-Testfrucht-Alias'})

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(CropSpecies.objects.filter(name='Zzz-Testfrucht-Alias').count(), 0)
        rejected.refresh_from_db()
        self.assertEqual(rejected.status, CropSpecies.STATUS_REJECTED)

    def test_species_create_notifies_public_library_moderators(self):
        staff_moderator = User.objects.create_user(
            username='staff-moderator', email='staff-moderator@example.com', password='testpass',
            is_active=True, is_staff=True,
        )
        group_moderator = User.objects.create_user(
            username='group-moderator', email='group-moderator@example.com',
            password='testpass', is_active=True,
        )
        grant_public_library_moderator_access(group_moderator)
        self.client.force_authenticate(user=self.user)

        response = self.client.post('/openfarmplanner/api/crop-species/', {'name': 'Tree onion'})

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        proposal = CropSpecies.objects.get(name='Tree onion')
        for recipient in (staff_moderator, group_moderator):
            notification = Notification.objects.get(recipient=recipient)
            self.assertEqual(
                notification.notification_type,
                Notification.TYPE_CROP_SPECIES_PROPOSAL_SUBMITTED,
            )
            self.assertEqual(notification.context, {'name': 'Tree onion'})
            self.assertEqual(
                notification.target_type,
                Notification.TARGET_PUBLIC_LIBRARY_MODERATION,
            )
            self.assertEqual(notification.target_id, proposal.id)
        # The proposer themselves is not a moderator here and gets nothing yet.
        self.assertFalse(Notification.objects.filter(recipient=self.user).exists())

    def test_species_create_does_not_notify_the_proposer_even_when_they_are_a_moderator(self):
        proposing_moderator = User.objects.create_user(
            username='proposing-moderator', email='proposing-moderator@example.com',
            password='testpass', is_active=True,
        )
        grant_public_library_moderator_access(proposing_moderator)
        other_moderator = User.objects.create_user(
            username='other-moderator', email='other-moderator@example.com',
            password='testpass', is_active=True,
        )
        grant_public_library_moderator_access(other_moderator)
        self.client.force_authenticate(user=proposing_moderator)

        response = self.client.post('/openfarmplanner/api/crop-species/', {'name': 'Self-proposed onion'})

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertFalse(Notification.objects.filter(recipient=proposing_moderator).exists())
        self.assertTrue(Notification.objects.filter(recipient=other_moderator).exists())

    def test_guest_demo_user_cannot_create_species_proposal(self):
        demo_session = create_guest_demo_session()
        self.client.force_authenticate(user=demo_session.user)

        response = self.client.post('/openfarmplanner/api/crop-species/', {'name': 'Demo species'})

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(response.data['code'], 'guest_demo_restricted')
        self.assertFalse(CropSpecies.objects.filter(name='Demo species').exists())

    def test_normal_user_cannot_list_or_review_species_proposals(self):
        proposal = CropSpecies.objects.create(name='Tree onion', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.user)
        self.client.force_authenticate(user=self.user)

        list_response = self.client.get('/openfarmplanner/api/crop-species/', {'include_proposed': 'true'})
        status_filter_response = self.client.get('/openfarmplanner/api/crop-species/', {'status': CropSpecies.STATUS_PROPOSED})
        approve_response = self.client.post(f'/openfarmplanner/api/crop-species/{proposal.id}/approve/', {}, format='json')

        self.assertEqual(list_response.status_code, status.HTTP_200_OK)
        self.assertNotIn('Tree onion', [item['name'] for item in list_response.data['results']])
        self.assertNotIn('Tree onion', [item['name'] for item in status_filter_response.data['results']])
        self.assertEqual(approve_response.status_code, status.HTTP_403_FORBIDDEN)

    def test_moderator_can_approve_species_proposal(self):
        moderator = User.objects.create_user(
            username='species-moderator',
            email='species-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        proposal = CropSpecies.objects.create(name='Tree onion', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.user)
        self.client.force_authenticate(user=moderator)

        response = self.client.post(
            f'/openfarmplanner/api/crop-species/{proposal.id}/approve/',
            self.species_approval_payload(review_note='Good addition.'),
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        proposal.refresh_from_db()
        self.assertEqual(proposal.status, CropSpecies.STATUS_PUBLISHED)
        self.assertEqual(proposal.name, 'Tree onion')
        self.assertEqual(
            proposal.translations_by_language(),
            {'de': 'Baumzwiebel', 'en': 'Tree onion', 'fr': 'Tree onion (fr)', 'es': 'Tree onion (es)'},
        )
        self.assertEqual(proposal.reviewed_by, moderator)
        self.assertEqual(proposal.review_note, 'Good addition.')
        notification = Notification.objects.get(recipient=self.user)
        self.assertEqual(notification.notification_type, Notification.TYPE_CROP_SPECIES_PROPOSAL_ACCEPTED)
        self.assertEqual(notification.context, {'name': 'Tree onion'})
        # No published variety of the proposer under this species yet, so the
        # notification points at the species itself.
        self.assertEqual(notification.target_type, Notification.TARGET_CROP_SPECIES)
        self.assertEqual(notification.target_id, proposal.id)
        self.assertFalse(notification.is_read)

    def test_species_approval_keeps_stored_synonyms_and_regional_names(self):
        """The approval dialog sends only common names; stored aliases must survive."""
        moderator = User.objects.create_user(
            username='species-alias-moderator',
            email='species-alias-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        proposal = CropSpecies.objects.create(
            name='Tree onion', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.user,
        )
        CropSpeciesTranslation.objects.create(
            species=proposal, language_code='de', common_name='Etagenzwiebel',
            synonyms=['Luftzwiebel'], regional_names={'austria': 'Etagenzwiebel'},
        )
        CropSpeciesTranslation.objects.create(
            species=proposal, language_code='en', common_name='Tree onion',
            synonyms=['Walking onion'],
        )
        CropSpeciesTranslation.objects.create(
            species=proposal, language_code='fr', common_name='Oignon rocambole',
            synonyms=['Oignon égyptien'],
        )
        CropSpeciesTranslation.objects.create(
            species=proposal, language_code='es', common_name='Cebolla egipcia',
        )
        self.client.force_authenticate(user=moderator)

        response = self.client.post(
            f'/openfarmplanner/api/crop-species/{proposal.id}/approve/',
            {
                'translations': [
                    {'language_code': 'de', 'common_name': 'Baumzwiebel'},
                    {'language_code': 'en', 'common_name': 'Tree onion', 'synonyms': []},
                ],
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        translations = {item.language_code: item for item in proposal.translations.all()}
        self.assertEqual(translations['de'].common_name, 'Baumzwiebel')
        self.assertEqual(translations['de'].synonyms, ['Luftzwiebel'])
        self.assertEqual(translations['de'].regional_names, {'austria': 'Etagenzwiebel'})
        # A field that is sent still replaces, even when empty.
        self.assertEqual(translations['en'].synonyms, [])
        self.assertEqual(translations['fr'].synonyms, ['Oignon égyptien'])

    def test_species_approval_notification_uses_proposers_ui_language(self):
        UserProjectSettings.objects.create(user=self.user, ui_language='de')
        moderator = User.objects.create_user(
            username='species-notification-moderator',
            email='species-notification-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        proposal = CropSpecies.objects.create(name='Tree onion', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.user)
        self.client.force_authenticate(user=moderator)

        response = self.client.post(
            f'/openfarmplanner/api/crop-species/{proposal.id}/approve/',
            self.species_approval_payload(german_name='Baumzwiebel', english_name='Tree onion'),
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        proposal.refresh_from_db()
        self.assertEqual(proposal.name, 'Tree onion')
        notification = Notification.objects.get(recipient=self.user)
        self.assertEqual(notification.context, {'name': 'Baumzwiebel'})

    def test_approving_a_proposal_links_the_notification_to_the_proposers_variety(self):
        moderator = User.objects.create_user(
            username='species-link-moderator',
            email='species-link-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        proposal = CropSpecies.objects.create(name='Tree onion', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.user)
        published_variety = PublicCrop.objects.create(
            name='Tree onion', variety='Egyptian', status=PublicCrop.STATUS_PUBLISHED,
            version=1, created_by=self.user, crop_species=proposal,
        )
        self.client.force_authenticate(user=moderator)

        self.client.post(
            f'/openfarmplanner/api/crop-species/{proposal.id}/approve/',
            self.species_approval_payload(),
            format='json',
        )

        notification = Notification.objects.get(recipient=self.user)
        self.assertEqual(notification.target_type, Notification.TARGET_PUBLIC_CROP)
        self.assertEqual(notification.target_id, published_variety.id)

    def test_reviewing_a_species_nobody_proposed_creates_no_notification(self):
        moderator = User.objects.create_user(
            username='species-seed-moderator',
            email='species-seed-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        proposal = CropSpecies.objects.create(name='Seeded species', status=CropSpecies.STATUS_PROPOSED)
        self.client.force_authenticate(user=moderator)

        response = self.client.post(
            f'/openfarmplanner/api/crop-species/{proposal.id}/approve/',
            self.species_approval_payload(german_name='Saat-Art', english_name='Seeded species'),
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(Notification.objects.count(), 0)

    def test_moderator_cannot_approve_species_without_required_translations(self):
        moderator = User.objects.create_user(
            username='species-translation-moderator',
            email='species-translation-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        proposal = CropSpecies.objects.create(name='Tree onion', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.user)
        self.client.force_authenticate(user=moderator)

        response = self.client.post(
            f'/openfarmplanner/api/crop-species/{proposal.id}/approve/',
            {'translations': [{'language_code': 'en', 'common_name': 'Tree onion'}]},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'missing_required_translations')
        self.assertEqual(response.data['detail'], 'Required crop species translations are missing.')
        self.assertEqual(response.data['missing_languages'], ['de', 'fr', 'es'])
        proposal.refresh_from_db()
        self.assertEqual(proposal.status, CropSpecies.STATUS_PROPOSED)

    def test_moderator_cannot_approve_duplicate_species_identity(self):
        moderator = User.objects.create_user(
            username='species-duplicate-moderator',
            email='species-duplicate-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        existing = CropSpecies.objects.create(name='Tree onion', status=CropSpecies.STATUS_PUBLISHED)
        CropSpeciesTranslation.objects.create(
            species=existing, language_code='de', common_name='Baumzwiebel',
        )
        CropSpeciesTranslation.objects.create(
            species=existing, language_code='en', common_name='Tree onion',
        )
        proposal = CropSpecies.objects.create(
            name='Egyptian onion', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.user,
        )
        self.client.force_authenticate(user=moderator)

        response = self.client.post(
            f'/openfarmplanner/api/crop-species/{proposal.id}/approve/',
            self.species_approval_payload(),
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'duplicate_crop_species')
        self.assertEqual(response.data['detail'], 'A published crop species with this name already exists.')
        self.assertEqual(response.data['duplicate'], {'id': existing.id, 'name': existing.name})
        proposal.refresh_from_db()
        self.assertEqual(proposal.status, CropSpecies.STATUS_PROPOSED)

    def _approval_moderator(self, username: str) -> User:
        moderator = User.objects.create_user(
            username=username, email=f'{username}@example.com', password='testpass', is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        self.client.force_authenticate(user=moderator)
        return moderator

    def test_species_approval_stores_the_edited_scientific_name(self):
        self._approval_moderator('species-scientific-moderator')
        proposal = CropSpecies.objects.create(
            name='Tree onion', scientific_name='Allium proliferm',
            status=CropSpecies.STATUS_PROPOSED,
            proposed_by=self.user,
        )

        response = self.client.post(
            f'/openfarmplanner/api/crop-species/{proposal.id}/approve/',
            {**self.species_approval_payload(), 'scientific_name': '  Allium  ×proliferum '},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['scientific_name'], 'Allium ×proliferum')
        proposal.refresh_from_db()
        self.assertEqual(proposal.status, CropSpecies.STATUS_PUBLISHED)
        self.assertEqual(proposal.scientific_name, 'Allium ×proliferum')

    def test_species_approval_without_scientific_name_keeps_the_proposed_one(self):
        """Bulk approval sends no scientific name and must leave it untouched."""
        self._approval_moderator('species-scientific-keep-moderator')
        CropSpecies.objects.create(
            name='Welsh onion', scientific_name='Allium fistulosum',
            status=CropSpecies.STATUS_PUBLISHED,
        )
        proposal = CropSpecies.objects.create(
            name='Tree onion', scientific_name='Allium fistulosum',
            status=CropSpecies.STATUS_PROPOSED,
            proposed_by=self.user,
        )

        response = self.client.post(
            f'/openfarmplanner/api/crop-species/{proposal.id}/approve/',
            self.species_approval_payload(),
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        proposal.refresh_from_db()
        self.assertEqual(proposal.scientific_name, 'Allium fistulosum')

    def test_species_approval_can_clear_the_scientific_name(self):
        self._approval_moderator('species-scientific-clear-moderator')
        proposal = CropSpecies.objects.create(
            name='Tree onion', scientific_name='Wrong name', status=CropSpecies.STATUS_PROPOSED,
            proposed_by=self.user,
        )

        response = self.client.post(
            f'/openfarmplanner/api/crop-species/{proposal.id}/approve/',
            {**self.species_approval_payload(), 'scientific_name': ''},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        proposal.refresh_from_db()
        self.assertEqual(proposal.scientific_name, '')

    def test_species_approval_rejects_an_invalid_scientific_name(self):
        self._approval_moderator('species-scientific-invalid-moderator')
        proposal = CropSpecies.objects.create(
            name='Tree onion', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.user,
        )

        for value in (['Allium'], 'A' * 201):
            response = self.client.post(
                f'/openfarmplanner/api/crop-species/{proposal.id}/approve/',
                {**self.species_approval_payload(), 'scientific_name': value},
                format='json',
            )
            self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
            self.assertEqual(response.data['code'], 'invalid_scientific_name')
        proposal.refresh_from_db()
        self.assertEqual(proposal.status, CropSpecies.STATUS_PROPOSED)

    def _published_cucumbers(self) -> list[CropSpecies]:
        cucumbers = []
        for english, german in (
            ('Pickling cucumber', 'Einlegegurke'),
            ('Snake cucumber', 'Schlangengurke'),
        ):
            species = CropSpecies.objects.create(
                name=english, scientific_name='Cucumis sativus',
                status=CropSpecies.STATUS_PUBLISHED,
            )
            CropSpeciesTranslation.objects.create(
                species=species, language_code='en', common_name=english,
            )
            CropSpeciesTranslation.objects.create(
                species=species, language_code='de', common_name=german,
                synonyms=['Eissalat'] if english == 'Snake cucumber' else [],
            )
            cucumbers.append(species)
        return cucumbers

    def _approve_cucumber_proposal(
        self, german: str, english: str, **extra: object,
    ) -> tuple[Response, CropSpecies]:
        proposal, _ = CropSpecies.objects.get_or_create(
            name=english,
            defaults={'status': CropSpecies.STATUS_PROPOSED, 'proposed_by': self.user},
        )
        payload = {
            **self.species_approval_payload(german_name=german, english_name=english),
            'scientific_name': 'cucumis sativus',
            **extra,
        }
        response = self.client.post(
            f'/openfarmplanner/api/crop-species/{proposal.id}/approve/', payload, format='json',
        )
        proposal.refresh_from_db()
        return response, proposal

    def test_species_approval_with_a_shared_scientific_name_needs_no_confirmation(self):
        self._approval_moderator('species-scientific-shared-moderator')
        self._published_cucumbers()

        response, proposal = self._approve_cucumber_proposal('Snackgurke', 'Snack mini')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(proposal.status, CropSpecies.STATUS_PUBLISHED)
        self.assertEqual(proposal.scientific_name, 'cucumis sativus')

    def test_species_approval_asks_when_a_shared_scientific_name_comes_with_a_similar_name(self):
        self._approval_moderator('species-scientific-similar-moderator')
        _, snake = self._published_cucumbers()

        response, proposal = self._approve_cucumber_proposal('Eissalate', 'Ice lettuce')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'shared_scientific_name')
        self.assertEqual(response.data['species_total'], 2)
        self.assertEqual(
            {item['id'] for item in response.data['species']},
            set(
                CropSpecies.objects
                .filter(scientific_name='Cucumis sativus')
                .values_list('id', flat=True),
            ),
        )
        self.assertEqual(response.data['species_group'], None)
        self.assertEqual(response.data['duplicate_signals'], [{
            'species_id': snake.id,
            'species_name': 'Snake cucumber',
            'species_display_name': 'Snake cucumber',
            'own_name': 'Eissalate',
            'matching_name': 'Eissalat',
        }])
        self.assertEqual(proposal.status, CropSpecies.STATUS_PROPOSED)
        self.assertEqual(proposal.scientific_name, '')

        response, proposal = self._approve_cucumber_proposal(
            'Eissalate', 'Ice lettuce', confirm_shared_scientific_name=True,
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(proposal.status, CropSpecies.STATUS_PUBLISHED)

    def test_species_approval_matches_a_similar_name_in_another_language(self):
        self._approval_moderator('species-scientific-language-moderator')
        self._published_cucumbers()

        response, _ = self._approve_cucumber_proposal('Gurkenpflanze', 'Pickling cucumbers')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(
            response.data['duplicate_signals'][0]['matching_name'], 'Pickling cucumber',
        )

    def test_species_approval_names_the_flagged_group_of_a_shared_scientific_name(self):
        self._approval_moderator('species-scientific-group-moderator')
        self._published_cucumbers()
        group = CropSpecies.objects.create(
            name='Cucumber', scientific_name='Cucumis sativus', is_species_group=True,
            status=CropSpecies.STATUS_PUBLISHED,
        )

        response, _ = self._approve_cucumber_proposal('Eissalate', 'Ice lettuce')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['species_group'], {
            'id': group.id, 'name': 'Cucumber', 'display_name': 'Cucumber',
        })

    def test_shared_scientific_name_preview_lists_species_without_signals_for_moderators(self):
        moderator = self._approval_moderator('species-scientific-preview-moderator')
        pickling, snake = self._published_cucumbers()
        proposal = CropSpecies.objects.create(
            name='Snack mini', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.user,
        )
        url = f'/openfarmplanner/api/crop-species/{proposal.id}/shared-scientific-name/'

        response = self.client.get(url, {'scientific_name': 'CUCUMIS SATIVUS'})

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(
            [item['id'] for item in response.data['species']], [pickling.id, snake.id],
        )
        self.assertEqual(response.data['duplicate_signals'], [])
        self.assertEqual(
            self.client.get(url, {'scientific_name': 'Unused name'}).data['species'], [],
        )
        self.client.force_authenticate(user=self.user)
        self.assertEqual(self.client.get(url).status_code, status.HTTP_403_FORBIDDEN)
        self.assertIsNotNone(moderator)

    def _species_patch(self, species: CropSpecies, payload: dict):
        return self.client.patch(
            f'/openfarmplanner/api/crop-species/{species.id}/', payload, format='json',
        )

    def test_editing_a_published_scientific_name_follows_the_same_rule(self):
        self._approval_moderator('species-scientific-edit-moderator')
        self._published_cucumbers()
        plain = CropSpecies.objects.create(
            name='Snack mini', status=CropSpecies.STATUS_PUBLISHED,
        )
        CropSpeciesTranslation.objects.create(
            species=plain, language_code='en', common_name='Snack mini',
        )
        similar = CropSpecies.objects.create(
            name='Ice lettuce', status=CropSpecies.STATUS_PUBLISHED,
        )
        CropSpeciesTranslation.objects.create(
            species=similar, language_code='en', common_name='Ice lettuce',
        )
        CropSpeciesTranslation.objects.create(
            species=similar, language_code='de', common_name='Eisgurke', synonyms=['Eissalate'],
        )

        response = self._species_patch(plain, {'scientific_name': 'Cucumis sativus'})
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        plain.refresh_from_db()
        self.assertEqual(plain.scientific_name, 'Cucumis sativus')

        response = self._species_patch(similar, {'scientific_name': 'Cucumis sativus'})
        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'shared_scientific_name')
        self.assertEqual(response.data['duplicate_signals'][0]['own_name'], 'Eissalate')
        similar.refresh_from_db()
        self.assertEqual(similar.scientific_name, '')

        response = self._species_patch(
            similar, {'scientific_name': 'Cucumis sativus', 'confirm_shared_scientific_name': True},
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        similar.refresh_from_db()
        self.assertEqual(similar.scientific_name, 'Cucumis sativus')

        response = self._species_patch(similar, {'scientific_name': 'cucumis  sativus'})
        self.assertEqual(response.status_code, status.HTTP_200_OK)

    def test_species_approval_still_blocks_a_duplicate_name_with_an_edited_scientific_name(self):
        self._approval_moderator('species-scientific-duplicate-moderator')
        existing = CropSpecies.objects.create(
            name='Tree onion', status=CropSpecies.STATUS_PUBLISHED,
        )
        CropSpeciesTranslation.objects.create(
            species=existing, language_code='en', common_name='Tree onion',
        )
        proposal = CropSpecies.objects.create(
            name='Egyptian onion', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.user,
        )

        response = self.client.post(
            f'/openfarmplanner/api/crop-species/{proposal.id}/approve/',
            {**self.species_approval_payload(), 'scientific_name': 'Allium ×proliferum'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'duplicate_crop_species')
        proposal.refresh_from_db()
        self.assertEqual(proposal.scientific_name, '')

    def test_moderator_can_reject_species_proposal(self):
        moderator = User.objects.create_user(
            username='species-reject-moderator',
            email='species-reject-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        proposal = CropSpecies.objects.create(name='Tree onion', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.user)
        self.client.force_authenticate(user=moderator)

        response = self.client.post(f'/openfarmplanner/api/crop-species/{proposal.id}/reject/', {'review_note': 'Duplicate common name.'}, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        proposal.refresh_from_db()
        self.assertEqual(proposal.status, CropSpecies.STATUS_REJECTED)
        self.assertEqual(proposal.review_note, 'Duplicate common name.')
        notification = Notification.objects.get(recipient=self.user)
        self.assertEqual(notification.notification_type, Notification.TYPE_CROP_SPECIES_PROPOSAL_REJECTED)
        self.assertEqual(notification.context, {'name': 'Tree onion'})

    def test_rejecting_a_proposal_removes_entries_already_published_under_it(self):
        moderator = User.objects.create_user(
            username='species-cleanup-moderator',
            email='species-cleanup-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        proposal = CropSpecies.objects.create(
            name='Karotsdasdas', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.user,
        )
        general_entry = PublicCrop.objects.create(
            name='Karotte', variety='', status=PublicCrop.STATUS_PUBLISHED,
            version=1, created_by=self.user, crop_species=proposal,
        )
        variety_entry = PublicCrop.objects.create(
            name='Karotte', variety='Solveig', status=PublicCrop.STATUS_PUBLISHED,
            version=1, created_by=self.user, crop_species=proposal,
        )
        self.client.force_authenticate(user=moderator)

        response = self.client.post(f'/openfarmplanner/api/crop-species/{proposal.id}/reject/', {}, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        general_entry.refresh_from_db()
        variety_entry.refresh_from_db()
        for entry in (general_entry, variety_entry):
            self.assertEqual(entry.status, PublicCrop.STATUS_REMOVED)
            self.assertEqual(entry.removal_reason, PublicCrop.REMOVAL_REASON_SPECIES_REJECTED)
            self.assertEqual(entry.status_changed_by, moderator)
        # The species itself is unaffected beyond its own status; its name is
        # left as-is for the moderation log/history, only the entries move.
        proposal.refresh_from_db()
        self.assertEqual(proposal.status, CropSpecies.STATUS_REJECTED)

    def test_rejecting_a_proposal_leaves_other_statuses_under_it_untouched(self):
        moderator = User.objects.create_user(
            username='species-cleanup-moderator-2',
            email='species-cleanup-moderator-2@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        proposal = CropSpecies.objects.create(
            name='Karotsdasdas 2', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.user,
        )
        withdrawn_entry = PublicCrop.objects.create(
            name='Karotte', variety='Withdrawn already', status=PublicCrop.STATUS_WITHDRAWN,
            version=1, created_by=self.user, crop_species=proposal,
        )
        self.client.force_authenticate(user=moderator)

        response = self.client.post(f'/openfarmplanner/api/crop-species/{proposal.id}/reject/', {}, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        withdrawn_entry.refresh_from_db()
        self.assertEqual(withdrawn_entry.status, PublicCrop.STATUS_WITHDRAWN)
        self.assertEqual(withdrawn_entry.removal_reason, '')

    def test_rejecting_a_proposal_notifies_other_contributors_of_removed_entries(self):
        """A collaborator who published under someone else's pending species
        must learn their own entry was pulled, not just the proposer."""
        moderator = User.objects.create_user(
            username='species-cleanup-moderator-3',
            email='species-cleanup-moderator-3@example.com',
            password='testpass',
            is_active=True,
        )
        collaborator = User.objects.create_user(
            username='species-cleanup-collaborator',
            email='species-cleanup-collaborator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        proposal = CropSpecies.objects.create(
            name='Karotsdasdas 3', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.user,
        )
        collaborator_entry = PublicCrop.objects.create(
            name='Karotte', variety='Collaborator', status=PublicCrop.STATUS_PUBLISHED,
            version=1, created_by=collaborator, crop_species=proposal,
        )
        self.client.force_authenticate(user=moderator)

        response = self.client.post(f'/openfarmplanner/api/crop-species/{proposal.id}/reject/', {}, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        collaborator_entry.refresh_from_db()
        self.assertEqual(collaborator_entry.status, PublicCrop.STATUS_REMOVED)
        collaborator_notification = Notification.objects.get(
            recipient=collaborator, notification_type=Notification.TYPE_PUBLIC_CROP_REMOVED,
        )
        self.assertEqual(collaborator_notification.target_id, collaborator_entry.id)
        # The proposer already gets the species-level notification and must
        # not also receive a redundant per-entry one.
        self.assertFalse(
            Notification.objects.filter(
                recipient=self.user, notification_type=Notification.TYPE_PUBLIC_CROP_REMOVED,
            ).exists(),
        )

    def test_rejecting_own_proposal_as_moderator_still_records_the_real_reason(self):
        """A moderator who proposed and self-published under their own proposal,
        then rejects it, must still get a moderation-tracked removal, not a
        self-reversible withdrawal that loses the reason."""
        moderator = User.objects.create_user(
            username='species-self-reject-moderator',
            email='species-self-reject-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        proposal = CropSpecies.objects.create(
            name='Karotsdasdas 4', status=CropSpecies.STATUS_PROPOSED, proposed_by=moderator,
        )
        own_entry = PublicCrop.objects.create(
            name='Karotte', variety='Self-published', status=PublicCrop.STATUS_PUBLISHED,
            version=1, created_by=moderator, crop_species=proposal,
        )
        self.client.force_authenticate(user=moderator)

        response = self.client.post(f'/openfarmplanner/api/crop-species/{proposal.id}/reject/', {}, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        own_entry.refresh_from_db()
        self.assertEqual(own_entry.status, PublicCrop.STATUS_REMOVED)
        self.assertEqual(own_entry.removal_reason, PublicCrop.REMOVAL_REASON_SPECIES_REJECTED)

    def test_normal_user_cannot_edit_or_delete_published_species(self):
        species = CropSpecies.objects.create(name='Purple Sprouting Broccoli', status=CropSpecies.STATUS_PUBLISHED)
        self.client.force_authenticate(user=self.user)

        update_response = self.client.patch(f'/openfarmplanner/api/crop-species/{species.id}/', {'name': 'Hacked'}, format='json')
        delete_response = self.client.delete(f'/openfarmplanner/api/crop-species/{species.id}/')

        self.assertEqual(update_response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(delete_response.status_code, status.HTTP_403_FORBIDDEN)
        species.refresh_from_db()
        self.assertEqual(species.name, 'Purple Sprouting Broccoli')

    def test_moderator_can_edit_and_delete_published_species(self):
        moderator = User.objects.create_user(
            username='species-edit-moderator',
            email='species-edit-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        species = CropSpecies.objects.create(name='Purple Sprouting Broccoli', status=CropSpecies.STATUS_PUBLISHED)
        self.client.force_authenticate(user=moderator)

        update_response = self.client.patch(f'/openfarmplanner/api/crop-species/{species.id}/', {'name': 'Purple Sprouting Broccoli (renamed)'}, format='json')
        self.assertEqual(update_response.status_code, status.HTTP_200_OK)
        species.refresh_from_db()
        self.assertEqual(species.name, 'Purple Sprouting Broccoli (renamed)')

        delete_response = self.client.delete(f'/openfarmplanner/api/crop-species/{species.id}/')
        self.assertEqual(delete_response.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(CropSpecies.objects.filter(id=species.id).exists())

    def test_user_can_request_moderator_access_once(self):
        self.client.force_authenticate(user=self.user)

        response = self.client.post(
            '/openfarmplanner/api/public-library/moderator-requests/',
            {'motivation': 'I can help.', 'team_name': 'Helper Team', 'languages': ['en']},
            format='json',
        )
        duplicate_response = self.client.post(
            '/openfarmplanner/api/public-library/moderator-requests/',
            {'motivation': 'Still can help.', 'team_name': 'Helper Team', 'languages': ['en']},
            format='json',
        )
        mine_response = self.client.get('/openfarmplanner/api/public-library/moderator-requests/mine/')

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(duplicate_response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(mine_response.data['is_moderator'])
        self.assertEqual(mine_response.data['request']['status'], PublicLibraryModeratorRequest.STATUS_PENDING)

    def test_guest_demo_user_cannot_request_moderator_access(self):
        demo_session = create_guest_demo_session()
        self.client.force_authenticate(user=demo_session.user)

        response = self.client.post(
            '/openfarmplanner/api/public-library/moderator-requests/',
            {'motivation': 'Demo request'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(response.data['code'], 'guest_demo_restricted')
        self.assertFalse(PublicLibraryModeratorRequest.objects.filter(user=demo_session.user).exists())

    def test_moderator_request_create_notifies_admins_only(self):
        admin = User.objects.create_user(
            username='request-admin', email='request-admin@example.com', password='testpass',
            is_active=True, is_staff=True,
        )
        plain_moderator = User.objects.create_user(
            username='plain-moderator', email='plain-moderator@example.com',
            password='testpass', is_active=True,
        )
        grant_public_library_moderator_access(plain_moderator)
        self.user.first_name = 'Ada'
        self.user.last_name = 'Lovelace'
        self.user.save()
        self.client.force_authenticate(user=self.user)

        response = self.client.post(
            '/openfarmplanner/api/public-library/moderator-requests/',
            {'motivation': 'I can help.', 'team_name': 'Ada Team', 'languages': ['en']},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        moderator_request = PublicLibraryModeratorRequest.objects.get(user=self.user)
        notification = Notification.objects.get(recipient=admin)
        self.assertEqual(
            notification.notification_type,
            Notification.TYPE_MODERATOR_REQUEST_SUBMITTED,
        )
        self.assertEqual(notification.context, {'name': 'Ada Lovelace'})
        self.assertEqual(notification.target_type, Notification.TARGET_PUBLIC_LIBRARY_MODERATION)
        self.assertEqual(notification.target_id, moderator_request.id)
        # A moderator without admin rights reviews species, not access requests.
        self.assertFalse(Notification.objects.filter(recipient=plain_moderator).exists())

    def test_admin_can_approve_moderator_request_without_staff_rights_for_user(self):
        admin = User.objects.create_user(
            username='admin',
            email='admin@example.com',
            password='testpass',
            is_active=True,
            is_staff=True,
        )
        moderator_request = PublicLibraryModeratorRequest.objects.create(
            user=self.user, motivation='I can help.',
        )
        self.client.force_authenticate(user=admin)

        response = self.client.post(
            f'/openfarmplanner/api/public-library/moderator-requests/{moderator_request.id}/approve/',
            {'review_note': 'Welcome.'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        moderator_request.refresh_from_db()
        self.user.refresh_from_db()
        self.assertEqual(moderator_request.status, PublicLibraryModeratorRequest.STATUS_APPROVED)
        self.assertTrue(self.user.has_perm('crops.moderate_crop_species'))
        self.assertFalse(self.user.is_staff)


class CropLibraryQueryCountTest(DRFAPITestCase):
    """Query-count regressions for the crop-library list endpoints.

    Both lists resolve a localized species name per row, so a missing prefetch
    turns into one query per result. The counts below must stay constant no
    matter how many rows the page holds — see
    `farm/tests/test_api_query_counts.py` for the same guard on the project
    API.
    """

    ROW_COUNT = 4

    def setUp(self):
        self.user = User.objects.create_user(
            username='crop-query-user', email='crop-query@example.com',
            password='testpass', is_active=True,
        )
        self.client.force_authenticate(user=self.user)
        for index in range(self.ROW_COUNT):
            species = CropSpecies.objects.create(name=f'Query count species {index}')
            CropSpeciesTranslation.objects.create(
                species=species, language_code='de', common_name=f'Art {index}',
            )
            CropSpeciesTranslation.objects.create(
                species=species, language_code='en', common_name=f'Species {index}',
            )
            PublicCrop.objects.create(
                name=f'Query count crop {index}', variety='Sorte', crop_species=species,
                status=PublicCrop.STATUS_PUBLISHED, version=1, created_by=self.user,
            )

    def test_crop_species_list_query_count(self):
        """`translations`, `display_name` and `display_language_code` all read
        the same prefetched translation rows."""
        # +1: species groups index, loaded once per page.
        # +1: species a committed merge or swap retired, once per request (#2762).
        with self.assertNumQueries(10):
            response = self.client.get('/openfarmplanner/api/crop-species/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertGreaterEqual(len(response.data['results']), self.ROW_COUNT)

    def test_crop_species_search_query_count_is_constant(self):
        """The ranked `q=` search path scores every species but must not add
        per-row queries: the count stays the same as the row count grows."""
        def count_queries() -> int:
            with CaptureQueriesContext(connection) as queries:
                response = self.client.get('/openfarmplanner/api/crop-species/', {'q': 'Art'})
            self.assertEqual(response.status_code, status.HTTP_200_OK)
            self.assertGreaterEqual(len(response.data['results']), self.ROW_COUNT)
            return len(queries)

        count_queries()  # warm per-process caches (permissions, content types)
        baseline = count_queries()
        for index in range(self.ROW_COUNT, self.ROW_COUNT * 2):
            species = CropSpecies.objects.create(
                name=f'Art {index}', status=CropSpecies.STATUS_PUBLISHED,
            )
            CropSpeciesTranslation.objects.create(
                species=species, language_code='de', common_name=f'Art {index}',
            )

        self.assertEqual(count_queries(), baseline)

    def test_crops_list_query_count(self):
        """Published crops resolve a species name, a description, the variety
        trade names and a contributor label per row, each prefetched once."""
        # +1: species groups index, loaded once per page.
        with self.assertNumQueries(9):
            response = self.client.get('/openfarmplanner/api/crop-library/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertGreaterEqual(len(response.data['results']), self.ROW_COUNT)

    def test_moderator_requests_list_query_count(self):
        moderator = User.objects.create_user(
            username='crop-query-admin', email='crop-query-admin@example.com',
            password='testpass', is_active=True, is_staff=True,
        )
        for index in range(self.ROW_COUNT):
            requester = User.objects.create_user(
                username=f'crop-query-requester-{index}',
                email=f'crop-query-requester-{index}@example.com',
                password='testpass',
                is_active=True,
            )
            PublicLibraryModeratorRequest.objects.create(user=requester, motivation='I can help.')
        self.client.force_authenticate(user=moderator)

        with self.assertNumQueries(4):
            response = self.client.get('/openfarmplanner/api/public-library/moderator-requests/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(response.data['results']), self.ROW_COUNT)


class CropSpeciesRejectionUndoTests(DRFAPITestCase):
    """Short-window atomic undo for crop-species proposal rejections (#3400)."""

    def setUp(self) -> None:
        from notifications.realtime import clear_delayed_notification_updates

        self.addCleanup(clear_delayed_notification_updates)
        self.proposer = User.objects.create_user(
            username='species-undo-proposer',
            email='species-undo-proposer@example.com',
            password='testpass',
            is_active=True,
        )
        self.contributor = User.objects.create_user(
            username='species-undo-contributor',
            email='species-undo-contributor@example.com',
            password='testpass',
            is_active=True,
        )
        self.relink_moderator = User.objects.create_user(
            username='species-undo-relink-mod',
            email='species-undo-relink-mod@example.com',
            password='testpass',
            is_active=True,
        )
        self.moderator = User.objects.create_user(
            username='species-undo-moderator',
            email='species-undo-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        self.other_moderator = User.objects.create_user(
            username='species-undo-other-mod',
            email='species-undo-other-mod@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(self.moderator)
        grant_public_library_moderator_access(self.other_moderator)
        grant_public_library_moderator_access(self.relink_moderator)

        self.moderator_client = APIClient()
        self.moderator_client.force_authenticate(user=self.moderator)
        self.other_moderator_client = APIClient()
        self.other_moderator_client.force_authenticate(user=self.other_moderator)
        self.proposer_client = APIClient()
        self.proposer_client.force_authenticate(user=self.proposer)
        self.contributor_client = APIClient()
        self.contributor_client.force_authenticate(user=self.contributor)
        self.relink_moderator_client = APIClient()
        self.relink_moderator_client.force_authenticate(user=self.relink_moderator)

    def _reject(self, species: CropSpecies, review_note: str = ''):
        return self.moderator_client.post(
            f'/openfarmplanner/api/crop-species/{species.id}/reject/',
            {'review_note': review_note},
            format='json',
        )

    def _undo(self, species: CropSpecies, body: dict, *, client: APIClient | None = None):
        return (client or self.moderator_client).post(
            f'/openfarmplanner/api/crop-species/{species.id}/undo-reject/',
            body,
            format='json',
        )

    def _visible_notifications(
        self, client: APIClient, *, after_window: bool = False,
    ) -> list[dict]:
        from datetime import timedelta
        from unittest import mock

        from django.utils import timezone

        from crops.services import REJECTION_UNDO_ACCEPTED_SECONDS

        if after_window:
            future = timezone.now() + timedelta(seconds=REJECTION_UNDO_ACCEPTED_SECONDS + 2)
            with mock.patch('django.utils.timezone.now', return_value=future):
                response = client.get('/openfarmplanner/api/notifications/')
        else:
            response = client.get('/openfarmplanner/api/notifications/')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response.data['results']

    def test_undo_without_entries_restores_pending_proposal_and_suppresses_notices(self) -> None:
        proposal = CropSpecies.objects.create(
            name='Sea kale',
            status=CropSpecies.STATUS_PROPOSED,
            proposed_by=self.proposer,
        )

        reject_resp = self._reject(proposal, review_note='Clicked by mistake')
        self.assertEqual(reject_resp.status_code, status.HTTP_200_OK, reject_resp.data)
        undo_meta = reject_resp.data['rejection_undo']
        self.assertTrue(undo_meta['token'])
        self.assertEqual(undo_meta['window_seconds'], 12)
        self.assertEqual(self._visible_notifications(self.proposer_client), [])

        # Listing/retrieving never exposes the undo token.
        listed = self.moderator_client.get('/openfarmplanner/api/crop-species/?status=rejected')
        self.assertEqual(listed.status_code, status.HTTP_200_OK)
        for item in listed.data['results']:
            self.assertNotIn('rejection_undo', item)
            self.assertNotIn('rejection_undo_token', item)

        undo_resp = self._undo(proposal, {'undo_token': undo_meta['token']})
        self.assertEqual(undo_resp.status_code, status.HTTP_200_OK, undo_resp.data)
        self.assertEqual(undo_resp.data['status'], CropSpecies.STATUS_PROPOSED)
        self.assertEqual(undo_resp.data['reviewed_by_label'], '')
        self.assertIsNone(undo_resp.data['reviewed_at'])
        self.assertEqual(undo_resp.data['review_note'], '')
        self.assertNotIn('rejection_undo', undo_resp.data)

        proposal.refresh_from_db()
        self.assertEqual(proposal.status, CropSpecies.STATUS_PROPOSED)
        self.assertIsNone(proposal.reviewed_by)
        self.assertIsNone(proposal.reviewed_at)
        self.assertEqual(proposal.review_note, '')
        self.assertIsNone(proposal.rejection_undo_token)
        self.assertIsNone(proposal.rejection_undo_expires_at)
        self.assertEqual(proposal.rejection_undo_snapshot, {})

        pending_list = self.moderator_client.get(
            '/openfarmplanner/api/crop-species/?status=proposed&include_proposed=1',
        )
        self.assertEqual(pending_list.status_code, status.HTTP_200_OK)
        self.assertIn(proposal.id, [item['id'] for item in pending_list.data['results']])

        # Even after the undo window expires, no rejection notification exists.
        self.assertEqual(self._visible_notifications(self.proposer_client, after_window=True), [])
        self.assertFalse(Notification.objects.filter(recipient=self.proposer).exists())

    def test_undo_just_after_the_offered_time_succeeds_with_notices_still_held(self) -> None:
        from datetime import timedelta
        from unittest import mock

        from crops.services import REJECTION_UNDO_WINDOW_SECONDS

        proposal = CropSpecies.objects.create(
            name='Cardoon', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.proposer,
        )
        PublicCrop.objects.create(
            name='Cardoon',
            variety='Plein Blanc',
            status=PublicCrop.STATUS_PUBLISHED,
            version=1,
            created_by=self.contributor,
            crop_species=proposal,
        )
        token = self._reject(proposal).data['rejection_undo']['token']
        proposal.refresh_from_db()
        late = proposal.reviewed_at + timedelta(seconds=REJECTION_UNDO_WINDOW_SECONDS + 1)

        with mock.patch('django.utils.timezone.now', return_value=late):
            self.assertEqual(self._visible_notifications(self.proposer_client), [])
            self.assertEqual(self._visible_notifications(self.contributor_client), [])
            undo_resp = self._undo(proposal, {'undo_token': token})

        self.assertEqual(undo_resp.status_code, status.HTTP_200_OK, undo_resp.data)
        self.assertEqual(undo_resp.data['status'], CropSpecies.STATUS_PROPOSED)
        self.assertEqual(
            self._visible_notifications(self.proposer_client, after_window=True), [],
        )
        self.assertEqual(
            self._visible_notifications(self.contributor_client, after_window=True), [],
        )

    def test_undo_with_entries_restores_only_entries_removed_by_this_rejection(self) -> None:
        from datetime import UTC, datetime

        from farm.models import PublicCropStatusEvent

        proposal = CropSpecies.objects.create(
            name='Yacon',
            status=CropSpecies.STATUS_PROPOSED,
            proposed_by=self.proposer,
        )
        original_published_at = datetime(2026, 6, 1, 12, 0, tzinfo=UTC)
        affected_entry = PublicCrop.objects.create(
            name='Yacon',
            variety='Morado',
            status=PublicCrop.STATUS_PUBLISHED,
            published_at=original_published_at,
            version=1,
            created_by=self.contributor,
            crop_species=proposal,
        )
        previously_removed = PublicCrop.objects.create(
            name='Yacon',
            variety='Test data entry',
            status=PublicCrop.STATUS_REMOVED,
            removal_reason=PublicCrop.REMOVAL_REASON_TEST_DATA,
            version=1,
            created_by=self.contributor,
            crop_species=proposal,
        )
        previously_withdrawn = PublicCrop.objects.create(
            name='Yacon',
            variety='Author withdrew',
            status=PublicCrop.STATUS_WITHDRAWN,
            version=1,
            created_by=self.proposer,
            crop_species=proposal,
        )

        reject_resp = self._reject(proposal)
        self.assertEqual(reject_resp.status_code, status.HTTP_200_OK, reject_resp.data)
        affected_entry.refresh_from_db()
        self.assertEqual(affected_entry.status, PublicCrop.STATUS_REMOVED)
        self.assertEqual(affected_entry.removal_reason, PublicCrop.REMOVAL_REASON_SPECIES_REJECTED)
        self.assertEqual(self._visible_notifications(self.proposer_client), [])
        self.assertEqual(self._visible_notifications(self.contributor_client), [])

        undo_token = reject_resp.data['rejection_undo']['token']
        undo_resp = self._undo(proposal, {'undo_token': undo_token})
        self.assertEqual(undo_resp.status_code, status.HTTP_200_OK, undo_resp.data)

        proposal.refresh_from_db()
        affected_entry.refresh_from_db()
        previously_removed.refresh_from_db()
        previously_withdrawn.refresh_from_db()

        self.assertEqual(proposal.status, CropSpecies.STATUS_PROPOSED)
        self.assertEqual(affected_entry.status, PublicCrop.STATUS_PUBLISHED)
        self.assertEqual(affected_entry.removal_reason, '')
        self.assertEqual(affected_entry.published_at, original_published_at)
        self.assertTrue(PublicCropStatusEvent.objects.filter(
            public_crop=affected_entry,
            from_status=PublicCrop.STATUS_REMOVED,
            to_status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.moderator,
        ).exists())

        # Earlier removed/withdrawn entries remain untouched.
        self.assertEqual(previously_removed.status, PublicCrop.STATUS_REMOVED)
        self.assertEqual(previously_removed.removal_reason, PublicCrop.REMOVAL_REASON_TEST_DATA)
        self.assertEqual(previously_withdrawn.status, PublicCrop.STATUS_WITHDRAWN)

        # Zero notifications left for proposer or contributor.
        self.assertEqual(self._visible_notifications(self.proposer_client, after_window=True), [])
        self.assertEqual(
            self._visible_notifications(self.contributor_client, after_window=True), [],
        )
        self.assertFalse(Notification.objects.filter(recipient=self.proposer).exists())
        self.assertFalse(Notification.objects.filter(recipient=self.contributor).exists())

    def test_undo_restores_only_relink_requests_cancelled_by_this_rejection(self) -> None:
        from django.utils import timezone

        from farm.models import PublicCropSpeciesRelinkRequest

        existing_species = CropSpecies.objects.create(
            name='Broad brassica', status=CropSpecies.STATUS_PUBLISHED,
        )
        proposal = CropSpecies.objects.create(
            name='Kalettes',
            status=CropSpecies.STATUS_PROPOSED,
            proposed_by=self.proposer,
        )
        entry_waiting = PublicCrop.objects.create(
            name='Broad brassica',
            variety='Autumn Star',
            status=PublicCrop.STATUS_PUBLISHED,
            version=1,
            created_by=self.contributor,
            crop_species=existing_species,
        )
        entry_old = PublicCrop.objects.create(
            name='Broad brassica',
            variety='Old cancelled',
            status=PublicCrop.STATUS_PUBLISHED,
            version=1,
            created_by=self.contributor,
            crop_species=existing_species,
        )
        waiting_relink = PublicCropSpeciesRelinkRequest.objects.create(
            public_crop=entry_waiting,
            from_crop_species=existing_species,
            to_crop_species=proposal,
            requested_by=self.relink_moderator,
            status=PublicCropSpeciesRelinkRequest.STATUS_PENDING,
        )
        already_cancelled = PublicCropSpeciesRelinkRequest.objects.create(
            public_crop=entry_old,
            from_crop_species=existing_species,
            to_crop_species=proposal,
            requested_by=self.relink_moderator,
            status=PublicCropSpeciesRelinkRequest.STATUS_CANCELLED,
            resolution_note='Superseded earlier.',
            resolved_at=timezone.now(),
        )

        reject_resp = self._reject(proposal)
        self.assertEqual(reject_resp.status_code, status.HTTP_200_OK, reject_resp.data)
        waiting_relink.refresh_from_db()
        self.assertEqual(waiting_relink.status, PublicCropSpeciesRelinkRequest.STATUS_CANCELLED)
        self.assertEqual(self._visible_notifications(self.relink_moderator_client), [])

        undo_token = reject_resp.data['rejection_undo']['token']
        undo_resp = self._undo(proposal, {'undo_token': undo_token})
        self.assertEqual(undo_resp.status_code, status.HTTP_200_OK, undo_resp.data)

        waiting_relink.refresh_from_db()
        already_cancelled.refresh_from_db()
        self.assertEqual(waiting_relink.status, PublicCropSpeciesRelinkRequest.STATUS_PENDING)
        self.assertEqual(waiting_relink.resolution_note, '')
        self.assertIsNone(waiting_relink.resolved_at)
        self.assertEqual(already_cancelled.status, PublicCropSpeciesRelinkRequest.STATUS_CANCELLED)
        self.assertEqual(already_cancelled.resolution_note, 'Superseded earlier.')
        self.assertEqual(
            self._visible_notifications(self.relink_moderator_client, after_window=True), [],
        )
        self.assertFalse(Notification.objects.filter(recipient=self.relink_moderator).exists())

    def test_notifications_deliver_after_window_and_late_undo_is_refused(self) -> None:
        from datetime import timedelta
        from unittest import mock

        from django.utils import timezone

        from crops.services import REJECTION_UNDO_ACCEPTED_SECONDS
        from farm.models import PublicCropSpeciesRelinkRequest

        existing_species = CropSpecies.objects.create(
            name='Existing lettuce', status=CropSpecies.STATUS_PUBLISHED,
        )
        proposal = CropSpecies.objects.create(
            name='Celtuce',
            status=CropSpecies.STATUS_PROPOSED,
            proposed_by=self.proposer,
        )
        published_entry = PublicCrop.objects.create(
            name='Celtuce',
            variety='Red Stem',
            status=PublicCrop.STATUS_PUBLISHED,
            version=1,
            created_by=self.contributor,
            crop_species=proposal,
        )
        relink_target = PublicCrop.objects.create(
            name='Existing lettuce',
            variety='Stem Type',
            status=PublicCrop.STATUS_PUBLISHED,
            version=1,
            created_by=self.contributor,
            crop_species=existing_species,
        )
        relink = PublicCropSpeciesRelinkRequest.objects.create(
            public_crop=relink_target,
            from_crop_species=existing_species,
            to_crop_species=proposal,
            requested_by=self.relink_moderator,
            status=PublicCropSpeciesRelinkRequest.STATUS_PENDING,
        )

        reject_resp = self._reject(proposal)
        self.assertEqual(reject_resp.status_code, status.HTTP_200_OK, reject_resp.data)
        token = reject_resp.data['rejection_undo']['token']

        # Held during the undo window for every recipient.
        self.assertEqual(self._visible_notifications(self.proposer_client), [])
        self.assertEqual(self._visible_notifications(self.contributor_client), [])
        self.assertEqual(self._visible_notifications(self.relink_moderator_client), [])

        expired_at = timezone.now() + timedelta(seconds=REJECTION_UNDO_ACCEPTED_SECONDS + 1)
        notifications_url = '/openfarmplanner/api/notifications/'
        with mock.patch('django.utils.timezone.now', return_value=expired_at):
            late_undo = self._undo(proposal, {'undo_token': token})
            proposer_notices = self.proposer_client.get(notifications_url).data['results']
            contributor_notices = self.contributor_client.get(notifications_url).data['results']
            relink_notices = self.relink_moderator_client.get(notifications_url).data['results']

        self.assertEqual(late_undo.status_code, status.HTTP_409_CONFLICT, late_undo.data)
        self.assertEqual(late_undo.data['code'], 'rejection_undo_expired')
        proposal.refresh_from_db()
        published_entry.refresh_from_db()
        relink.refresh_from_db()
        self.assertEqual(proposal.status, CropSpecies.STATUS_REJECTED)
        self.assertEqual(published_entry.status, PublicCrop.STATUS_REMOVED)
        self.assertEqual(relink.status, PublicCropSpeciesRelinkRequest.STATUS_CANCELLED)
        self.assertEqual(
            [n['notification_type'] for n in proposer_notices],
            [Notification.TYPE_CROP_SPECIES_PROPOSAL_REJECTED],
        )
        self.assertEqual(
            [n['notification_type'] for n in contributor_notices],
            [Notification.TYPE_PUBLIC_CROP_REMOVED],
        )
        self.assertEqual(
            [n['notification_type'] for n in relink_notices],
            [Notification.TYPE_PUBLIC_CROP_SPECIES_RELINK_CANCELLED],
        )

    def test_undo_refused_cleanly_when_species_or_affected_records_changed_meanwhile(self) -> None:
        from farm.models import PublicCropSpeciesRelinkRequest

        # 1. Proposal revived by re-proposing the same name.
        proposal_revived = CropSpecies.objects.create(
            name='Oca', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.proposer,
        )
        reject_1 = self._reject(proposal_revived)
        token_1 = reject_1.data['rejection_undo']['token']
        revive_resp = self.contributor_client.post(
            '/openfarmplanner/api/crop-species/', {'name': 'Oca'}, format='json',
        )
        self.assertEqual(revive_resp.status_code, status.HTTP_200_OK)
        conflict_1 = self._undo(proposal_revived, {'undo_token': token_1})
        self.assertEqual(conflict_1.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(conflict_1.data['code'], 'rejection_undo_conflict')
        proposal_revived.refresh_from_db()
        self.assertEqual(proposal_revived.proposed_by, self.contributor)

        # 2. Rejected species edited by a moderator in the meantime.
        proposal_edited = CropSpecies.objects.create(
            name='Mashua', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.proposer,
        )
        reject_2 = self._reject(proposal_edited)
        token_2 = reject_2.data['rejection_undo']['token']
        patch_resp = self.other_moderator_client.patch(
            f'/openfarmplanner/api/crop-species/{proposal_edited.id}/?status=rejected',
            {'scientific_name': 'Tropaeolum tuberosum'},
            format='json',
        )
        self.assertEqual(patch_resp.status_code, status.HTTP_200_OK, patch_resp.data)
        conflict_2 = self._undo(proposal_edited, {'undo_token': token_2})
        self.assertEqual(conflict_2.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(conflict_2.data['code'], 'rejection_undo_conflict')
        proposal_edited.refresh_from_db()
        self.assertEqual(proposal_edited.status, CropSpecies.STATUS_REJECTED)
        self.assertEqual(proposal_edited.scientific_name, 'Tropaeolum tuberosum')

        # 3. Affected entry changed in the meantime -> nothing restored (not even the proposal).
        proposal_entry = CropSpecies.objects.create(
            name='Ulluco', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.proposer,
        )
        entry_a = PublicCrop.objects.create(
            name='Ulluco', variety='A', status=PublicCrop.STATUS_PUBLISHED,
            version=1, created_by=self.contributor, crop_species=proposal_entry,
        )
        entry_b = PublicCrop.objects.create(
            name='Ulluco', variety='B', status=PublicCrop.STATUS_PUBLISHED,
            version=1, created_by=self.contributor, crop_species=proposal_entry,
        )
        reject_3 = self._reject(proposal_entry)
        token_3 = reject_3.data['rejection_undo']['token']
        entry_b.status_note = 'Updated by another moderation action'
        entry_b.save(update_fields=['status_note', 'updated_at'])

        conflict_3 = self._undo(proposal_entry, {'undo_token': token_3})
        self.assertEqual(conflict_3.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(conflict_3.data['code'], 'rejection_undo_conflict')
        proposal_entry.refresh_from_db()
        entry_a.refresh_from_db()
        entry_b.refresh_from_db()
        self.assertEqual(proposal_entry.status, CropSpecies.STATUS_REJECTED)
        self.assertEqual(entry_a.status, PublicCrop.STATUS_REMOVED)
        self.assertEqual(entry_b.status, PublicCrop.STATUS_REMOVED)

        # 4. Target entry of a cancelled relink received a new pending relink -> refused atomically.
        base_species = CropSpecies.objects.create(
            name='Base bean', status=CropSpecies.STATUS_PUBLISHED,
        )
        other_proposal = CropSpecies.objects.create(
            name='Runner bean alt', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.proposer,
        )
        proposal_relink = CropSpecies.objects.create(
            name='Tepary bean', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.proposer,
        )
        relink_entry = PublicCrop.objects.create(
            name='Base bean', variety='Sonora', status=PublicCrop.STATUS_PUBLISHED,
            version=1, created_by=self.contributor, crop_species=base_species,
        )
        cancelled_relink = PublicCropSpeciesRelinkRequest.objects.create(
            public_crop=relink_entry,
            from_crop_species=base_species,
            to_crop_species=proposal_relink,
            requested_by=self.relink_moderator,
            status=PublicCropSpeciesRelinkRequest.STATUS_PENDING,
        )
        reject_4 = self._reject(proposal_relink)
        token_4 = reject_4.data['rejection_undo']['token']
        PublicCropSpeciesRelinkRequest.objects.create(
            public_crop=relink_entry,
            from_crop_species=base_species,
            to_crop_species=other_proposal,
            requested_by=self.relink_moderator,
            status=PublicCropSpeciesRelinkRequest.STATUS_PENDING,
        )

        conflict_4 = self._undo(proposal_relink, {'undo_token': token_4})
        self.assertEqual(conflict_4.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(conflict_4.data['code'], 'rejection_undo_conflict')
        proposal_relink.refresh_from_db()
        cancelled_relink.refresh_from_db()
        self.assertEqual(proposal_relink.status, CropSpecies.STATUS_REJECTED)
        self.assertEqual(cancelled_relink.status, PublicCropSpeciesRelinkRequest.STATUS_CANCELLED)

    def test_undo_permissions_actor_scoping_validation_and_replay_protection(self) -> None:
        proposal = CropSpecies.objects.create(
            name='Skirret', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.proposer,
        )
        reject_resp = self._reject(proposal)
        token = reject_resp.data['rejection_undo']['token']

        # Non-moderator is forbidden.
        non_mod = self._undo(proposal, {'undo_token': token}, client=self.proposer_client)
        self.assertEqual(non_mod.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(non_mod.data['code'], 'moderator_required')

        # Different moderator cannot undo even with the token.
        other_mod = self._undo(proposal, {'undo_token': token}, client=self.other_moderator_client)
        self.assertEqual(other_mod.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(other_mod.data['code'], 'rejection_undo_conflict')

        # Missing/blank token is 400; wrong token is 409; non-object body is 400.
        missing = self._undo(proposal, {})
        self.assertEqual(missing.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(missing.data['code'], 'undo_token_required')
        wrong = self._undo(proposal, {'undo_token': 'wrong-token'})
        self.assertEqual(wrong.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(wrong.data['code'], 'rejection_undo_conflict')
        bad_body = self.moderator_client.post(
            f'/openfarmplanner/api/crop-species/{proposal.id}/undo-reject/',
            ['not-an-object'],
            format='json',
        )
        self.assertEqual(bad_body.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(bad_body.data['code'], 'invalid_request_body')

        # First valid undo succeeds; replay fails cleanly.
        first = self._undo(proposal, {'undo_token': token})
        self.assertEqual(first.status_code, status.HTTP_200_OK)
        replay = self._undo(proposal, {'undo_token': token})
        self.assertEqual(replay.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(replay.data['code'], 'rejection_undo_conflict')

