"""Tests for the Sorte -> general Kultur value resolver."""

from decimal import Decimal

from django.test import TestCase

from crops.models import CropSpecies
from farm.models import Crop, Project
from farm.services.crop_inheritance import (
    CROP_INHERITABLE_FIELDS,
    build_effective_crop_values,
    build_general_crop_index,
    build_inherited_crop_values,
    clear_species_invariant_overrides,
    get_general_crop,
    is_unset_crop_value,
    resolve_crop_field,
    resolve_effective_rotation_break_years,
)


class CropInheritanceTest(TestCase):
    """A Sorte falls back to the general Kultur of the same species and project."""

    def setUp(self):
        self.project = Project.objects.create(
            name='Inheritance Project', slug='inheritance-project',
        )
        self.other_project = Project.objects.create(name='Other Project', slug='other-project')
        self.species = CropSpecies.objects.create(name='Daucus carota')
        self.other_species = CropSpecies.objects.create(name='Beta vulgaris')
        self.general = Crop.objects.create(
            name='Karotte',
            variety='',
            project=self.project,
            crop_species=self.species,
            growth_duration_days=70,
            harvest_duration_days=21,
            propagation_duration_days=14,
            harvest_method='per_sqm',
            expected_yield=Decimal('3.50'),
            row_spacing_m=0.3,
            distance_within_row_m=0.05,
            sowing_depth_m=0.02,
            crop_family_id='Apiaceae',
            nutrient_demand='medium',
            rotation_break_years=4,
            thousand_kernel_weight_g=Decimal('1.20'),
            seed_rate_direct_value=2.0,
            seed_rate_direct_unit='g/m²',
            cultivation_types=['direct_sowing'],
            cultivation_type='direct_sowing',
        )

    def _variety(self, **kwargs) -> Crop:
        defaults = {
            'name': 'Karotte',
            'variety': 'Nantaise',
            'project': self.project,
            'crop_species': self.species,
        }
        defaults.update(kwargs)
        return Crop.objects.create(**defaults)

    def test_site_health_fields_are_inherited_until_the_sorte_sets_its_own(self):
        Crop.objects.filter(pk=self.general.pk).update(
            light_requirement='full_sun', winter_hardiness='not_hardy',
            life_cycle='annual', pests_diseases='Late blight',
        )
        variety = self._variety(winter_hardiness='hardy')

        self.assertEqual(resolve_crop_field(variety, 'light_requirement'), ['full_sun'])
        self.assertEqual(resolve_crop_field(variety, 'life_cycle'), 'annual')
        self.assertEqual(resolve_crop_field(variety, 'pests_diseases'), 'Late blight')
        self.assertEqual(resolve_crop_field(variety, 'winter_hardiness'), 'hardy')
        self.assertNotIn('winter_hardiness', build_inherited_crop_values(variety))

    def test_seed_type_is_never_inherited(self):
        self.assertNotIn('seed_type', CROP_INHERITABLE_FIELDS)
        self.general.seed_type = 'f1_hybrid'
        Crop.objects.filter(pk=self.general.pk).update(seed_type='f1_hybrid')
        variety = self._variety()

        self.assertEqual(resolve_crop_field(variety, 'seed_type'), '')
        self.assertNotIn('seed_type', build_inherited_crop_values(variety))
        self.assertNotIn('seed_type', build_effective_crop_values(variety))

    def test_unset_detection_treats_zero_and_false_as_values(self):
        self.assertTrue(is_unset_crop_value(None))
        self.assertTrue(is_unset_crop_value(''))
        self.assertTrue(is_unset_crop_value('   '))
        self.assertTrue(is_unset_crop_value('-'))
        self.assertTrue(is_unset_crop_value([]))
        self.assertFalse(is_unset_crop_value(0))
        self.assertFalse(is_unset_crop_value(0.0))
        self.assertFalse(is_unset_crop_value(False))
        self.assertFalse(is_unset_crop_value(['direct_sowing']))

    def test_general_crop_is_found_for_a_linked_variety(self):
        variety = self._variety()
        self.assertEqual(get_general_crop(variety), self.general)

    def test_general_crop_of_the_kultur_itself_is_none(self):
        self.assertIsNone(get_general_crop(self.general))

    def test_variety_without_species_inherits_from_general_crop(self):
        general_free = Crop.objects.create(
            name='Mangold',
            variety='',
            project=self.project,
            crop_species=None,
            growth_duration_days=55,
            harvest_duration_days=25,
            crop_family_id='Amaranthaceae',
            nutrient_demand='medium',
            rotation_break_years=3,
        )
        variety = Crop.objects.create(
            name='Mangold',
            variety='Bright Lights',
            project=self.project,
            crop_species=None,
        )
        self.assertEqual(variety.general_crop_id, general_free.pk)
        self.assertEqual(get_general_crop(variety), general_free)
        self.assertEqual(resolve_crop_field(variety, 'growth_duration_days'), 55)
        self.assertEqual(resolve_crop_field(variety, 'harvest_duration_days'), 25)
        self.assertEqual(resolve_crop_field(variety, 'crop_family'), 'Amaranthaceae')
        self.assertEqual(resolve_crop_field(variety, 'nutrient_demand'), 'medium')
        self.assertEqual(resolve_crop_field(variety, 'rotation_break_years'), 3)

    def test_general_crop_from_another_project_is_ignored(self):
        variety = self._variety(project=self.other_project)
        self.assertIsNone(get_general_crop(variety))

    def test_general_crop_of_another_species_is_ignored(self):
        variety = self._variety(crop_species=self.other_species)
        self.assertIsNone(get_general_crop(variety))

    def test_soft_deleted_general_crop_is_ignored(self):
        from django.utils import timezone

        self.general.deleted_at = timezone.now()
        self.general.save(update_fields=['deleted_at'])
        variety = self._variety()
        self.assertIsNone(get_general_crop(variety))

    def test_unset_field_resolves_to_the_general_value(self):
        variety = self._variety()
        self.assertEqual(resolve_crop_field(variety, 'harvest_duration_days'), 21)
        self.assertEqual(resolve_crop_field(variety, 'row_spacing_m'), 0.3)
        self.assertEqual(resolve_crop_field(variety, 'crop_family'), 'Apiaceae')
        self.assertEqual(resolve_crop_field(variety, 'rotation_break_years'), 4)

    def test_own_field_wins_over_the_general_value(self):
        variety = self._variety(harvest_duration_days=7, expected_yield=Decimal('9.99'))
        self.assertEqual(resolve_crop_field(variety, 'harvest_duration_days'), 7)
        self.assertEqual(resolve_crop_field(variety, 'expected_yield'), Decimal('9.99'))

    def test_species_invariant_field_always_inherits_ignoring_a_raw_value(self):
        """``crop_family`` / ``nutrient_demand`` / ``rotation_break_years``
        describe the species: a leftover raw value on a linked Sorte is ignored
        entirely, the effective value is always the general Kultur's.
        """
        variety = self._variety(
            crop_family_id='Solanaceae',
            nutrient_demand='high',
            rotation_break_years=9,
        )
        self.assertEqual(resolve_crop_field(variety, 'crop_family'), 'Apiaceae')
        self.assertEqual(resolve_crop_field(variety, 'nutrient_demand'), 'medium')
        self.assertEqual(resolve_crop_field(variety, 'rotation_break_years'), 4)

        inherited = build_inherited_crop_values(variety)
        self.assertEqual(inherited['crop_family'], 'Apiaceae')
        self.assertEqual(inherited['nutrient_demand'], 'medium')
        self.assertEqual(inherited['rotation_break_years'], 4)

        effective = build_effective_crop_values(variety)
        self.assertEqual(effective['crop_family'], 'Apiaceae')
        self.assertEqual(effective['rotation_break_years'], 4)

    def test_species_invariant_field_is_empty_when_the_kultur_has_none(self):
        """A raw Sorte value is never the fallback for a species-invariant field."""
        self.general.crop_family_id = None
        self.general.nutrient_demand = ''
        self.general.rotation_break_years = None
        self.general.save(update_fields=['crop_family', 'nutrient_demand', 'rotation_break_years'])
        variety = self._variety(crop_family_id='Solanaceae', rotation_break_years=9)
        self.assertIsNone(resolve_crop_field(variety, 'crop_family'))
        self.assertIsNone(resolve_crop_field(variety, 'rotation_break_years'))
        effective = build_effective_crop_values(variety)
        self.assertIsNone(effective['crop_family'])
        self.assertIsNone(effective['rotation_break_years'])
        self.assertNotIn('crop_family', build_inherited_crop_values(variety))

    def test_free_text_variety_keeps_its_own_species_invariant_values(self):
        """No ``crop_species`` -> nothing to inherit from -> the raw values stand."""
        variety = self._variety(
            crop_species=None, crop_family_id='Fabaceae', rotation_break_years=2,
        )
        self.assertEqual(resolve_crop_field(variety, 'crop_family'), 'Fabaceae')
        self.assertEqual(resolve_crop_field(variety, 'rotation_break_years'), 2)

    def test_zero_is_an_own_value_and_does_not_inherit(self):
        variety = self._variety(harvest_duration_days=0, sowing_calculation_safety_percent=0)
        self.assertEqual(resolve_crop_field(variety, 'harvest_duration_days'), 0)
        self.assertEqual(resolve_crop_field(variety, 'sowing_calculation_safety_percent'), 0)

    def test_unset_field_stays_unset_when_the_general_kultur_has_no_value_either(self):
        variety = self._variety()
        self.assertIsNone(resolve_crop_field(variety, 'seeding_requirement'))

    def test_non_inheritable_field_is_never_resolved(self):
        variety = self._variety(notes='')
        self.general.notes = 'General notes'
        self.general.save(update_fields=['notes'])
        self.assertEqual(resolve_crop_field(variety, 'notes'), '')

    def test_inherited_values_only_contain_fallback_fields(self):
        variety = self._variety(harvest_duration_days=7)
        inherited = build_inherited_crop_values(variety)
        self.assertNotIn('harvest_duration_days', inherited)
        self.assertEqual(inherited['growth_duration_days'], 70)
        self.assertEqual(inherited['seed_rate_direct_unit'], 'g/m²')
        self.assertNotIn('seeding_requirement', inherited)

    def test_inherited_values_are_empty_without_a_general_crop(self):
        orphan = Crop.objects.create(
            name='Pastinake', variety='Halblange', project=self.project, crop_species=None,
        )
        self.assertEqual(build_inherited_crop_values(orphan), {})
        self.assertEqual(build_inherited_crop_values(self.general), {})

    def test_effective_values_cover_every_inheritable_field(self):
        variety = self._variety(harvest_duration_days=7)
        effective = build_effective_crop_values(variety)
        self.assertEqual(set(effective), set(CROP_INHERITABLE_FIELDS))
        self.assertEqual(effective['harvest_duration_days'], 7)
        self.assertEqual(effective['growth_duration_days'], 70)
        self.assertIsNone(effective['seeding_requirement'])

    def test_index_resolves_without_a_query_per_crop(self):
        varieties = [self._variety(variety=f'Sorte {index}') for index in range(3)]
        with self.assertNumQueries(1):
            index = build_general_crop_index(self.project.id)
        with self.assertNumQueries(0):
            for variety in varieties:
                self.assertEqual(resolve_crop_field(variety, 'growth_duration_days', index), 70)

    def test_index_is_scoped_to_one_project(self):
        Crop.objects.create(
            name='Karotte', variety='', project=self.other_project,
            crop_species=self.species, growth_duration_days=99,
        )
        index = build_general_crop_index(self.project.id)
        self.assertEqual(index[self.species.id], self.general)

    def test_clear_species_invariant_overrides_resets_a_linked_variety(self):
        variety = self._variety(
            crop_family_id='Poaceae', nutrient_demand='high', rotation_break_years=9,
            harvest_duration_days=7,
        )
        reset = clear_species_invariant_overrides(variety)
        self.assertEqual(set(reset), {'crop_family', 'nutrient_demand', 'rotation_break_years'})
        variety.refresh_from_db()
        self.assertIsNone(variety.crop_family_id)
        self.assertEqual(variety.nutrient_demand, '')
        self.assertIsNone(variety.rotation_break_years)
        # non-invariant own values are untouched
        self.assertEqual(variety.harvest_duration_days, 7)

    def test_clear_species_invariant_overrides_is_a_noop_when_already_clean(self):
        variety = self._variety()
        with self.assertNumQueries(0):
            self.assertEqual(clear_species_invariant_overrides(variety), [])

    def test_clear_species_invariant_overrides_skips_free_text_varieties(self):
        variety = self._variety(crop_species=None, crop_family_id='Fabaceae', rotation_break_years=2)
        self.assertEqual(clear_species_invariant_overrides(variety), [])
        variety.refresh_from_db()
        self.assertEqual(variety.crop_family_id, 'Fabaceae')

    def test_linked_orphan_keeps_its_only_species_invariant_values(self):
        orphan_species = CropSpecies.objects.create(name='Daucus carota subsp. sativus')
        orphan = self._variety(
            crop_species=orphan_species,
            crop_family_id='Apiaceae',
            nutrient_demand='medium',
            rotation_break_years=3,
        )

        self.assertEqual(resolve_crop_field(orphan, 'crop_family'), 'Apiaceae')
        self.assertEqual(build_effective_crop_values(orphan)['crop_family'], 'Apiaceae')
        self.assertEqual(clear_species_invariant_overrides(orphan), [])
        orphan.refresh_from_db()
        self.assertEqual(orphan.crop_family_id, 'Apiaceae')

    def test_lookup_is_cached_on_the_instance(self):
        variety = self._variety()
        with self.assertNumQueries(1):
            get_general_crop(variety)
        with self.assertNumQueries(0):
            get_general_crop(variety)


class EffectiveRotationBreakTest(TestCase):
    """Own rotation_break_years, else the family default, else none."""

    def setUp(self):
        self.project = Project.objects.create(name='Rotation Project', slug='rotation-project')
        self.species = CropSpecies.objects.create(name='Brassica oleracea')

    def _crop(self, **kwargs) -> Crop:
        return Crop.objects.create(project=self.project, name='Kohl', **kwargs)

    def test_own_value_wins_over_the_family_default(self):
        crop = self._crop(crop_family_id='Brassicaceae', rotation_break_years=6)
        self.assertEqual(resolve_effective_rotation_break_years(crop), 6)

    def test_zero_is_an_own_value(self):
        crop = self._crop(crop_family_id='Brassicaceae', rotation_break_years=0)
        self.assertEqual(resolve_effective_rotation_break_years(crop), 0)

    def test_family_default_fills_a_missing_own_value(self):
        crop = self._crop(crop_family_id='Brassicaceae')
        self.assertEqual(resolve_effective_rotation_break_years(crop), 4)

    def test_family_without_default_and_no_family_resolve_to_none(self):
        grass = self._crop(crop_family_id='Poaceae')
        self.assertIsNone(resolve_effective_rotation_break_years(grass))
        no_family = Crop.objects.create(project=self.project, name='Ohne Familie')
        self.assertIsNone(resolve_effective_rotation_break_years(no_family))

    def test_linked_sorte_uses_the_family_and_break_of_its_general_kultur(self):
        self._crop(crop_species=self.species, variety='', crop_family_id='Solanaceae')
        sorte = self._crop(
            crop_species=self.species, variety='Rotkohl',
            crop_family_id='Fabaceae', rotation_break_years=9,
        )
        self.assertEqual(resolve_effective_rotation_break_years(sorte), 3)

    def test_passed_defaults_avoid_loading_the_family_list(self):
        crop = self._crop(crop_family_id='Brassicaceae')
        with self.assertNumQueries(0):
            self.assertEqual(
                resolve_effective_rotation_break_years(crop, family_default_breaks={'Brassicaceae': 5}),
                5,
            )


class LinkedVarietyCultivationTypesInheritanceTest(TestCase):
    """Regression coverage for #2569: linked Sorten keep inherited cultivation types on edit."""

    def setUp(self):
        from django.contrib.auth import get_user_model
        from rest_framework.test import APIClient

        from farm.models import ProjectApiToken, ProjectMembership

        user_model = get_user_model()
        self.user = user_model.objects.create_user(
            username='sorte_tester',
            email='sorte@example.com',
            password='password123',
        )
        self.project = Project.objects.create(
            name='Cultivation Inheritance',
            slug='cultivation-inheritance',
        )
        ProjectMembership.objects.create(
            user=self.user,
            project=self.project,
            role=ProjectMembership.ROLE_ADMIN,
        )
        _, self.raw_token = ProjectApiToken.create_token(
            user=self.user,
            project=self.project,
            name='Crop Sync Token',
            scope=ProjectApiToken.SCOPE_WRITE,
        )
        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {self.raw_token}')
        self.species = CropSpecies.objects.create(name='Daucus carota')
        self.general = Crop.objects.create(
            name='Karotte',
            variety='',
            project=self.project,
            crop_species=self.species,
            cultivation_types=['direct_sowing'],
            cultivation_type='direct_sowing',
            seed_rate_direct_value=2.0,
            seed_rate_direct_unit='g_per_m2',
        )
        self.variety = Crop.objects.create(
            name='Karotte',
            variety='Rodelika',
            project=self.project,
            crop_species=self.species,
            cultivation_types=[],
            cultivation_type='',
        )

    def _assert_inheriting_direct_sowing(self, data: dict) -> None:
        self.assertEqual(data['cultivation_types'], [])
        self.assertEqual(data['cultivation_type'], '')
        self.assertIn('cultivation_types', data['inherited_fields'])
        self.assertIn('cultivation_type', data['inherited_fields'])
        self.assertEqual(data['effective_values']['cultivation_types'], ['direct_sowing'])
        self.assertEqual(data['effective_values']['cultivation_type'], 'direct_sowing')

    def test_patch_unrelated_fields_via_token_preserves_inherited_cultivation_types(self):
        url = f'/openfarmplanner/api/crops/{self.variety.pk}/'
        for payload, field, expected in (
            ({'growth_duration_days': 102}, 'growth_duration_days', 102),
            ({'notes': 'Gute Lagersorte'}, 'notes', 'Gute Lagersorte'),
            ({'row_spacing_m': 0.35}, 'row_spacing_m', 0.35),
        ):
            response = self.client.patch(url, payload, format='json')
            self.assertEqual(response.status_code, 200, response.data)
            self.assertEqual(response.data[field], expected)
            self._assert_inheriting_direct_sowing(response.data)

            fetched = self.client.get(url)
            self.assertEqual(fetched.status_code, 200)
            self._assert_inheriting_direct_sowing(fetched.data)

    def test_put_omitting_cultivation_types_preserves_inheritance(self):
        url = f'/openfarmplanner/api/crops/{self.variety.pk}/'
        response = self.client.put(
            url,
            {
                'name': 'Karotte',
                'variety': 'Rodelika',
                'crop_species': self.species.pk,
                'growth_duration_days': 95,
                'notes': 'Updated via PUT',
            },
            format='json',
        )
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['growth_duration_days'], 95)
        self._assert_inheriting_direct_sowing(response.data)

    def test_explicit_empty_list_or_null_resets_linked_variety_to_inherit(self):
        url = f'/openfarmplanner/api/crops/{self.variety.pk}/'
        for reset_value in ([], None):
            override = self.client.patch(
                url,
                {'cultivation_types': ['pre_cultivation']},
                format='json',
            )
            self.assertEqual(override.status_code, 200, override.data)
            self.assertEqual(override.data['cultivation_types'], ['pre_cultivation'])
            self.assertNotIn('cultivation_types', override.data['inherited_fields'])

            reset = self.client.patch(
                url,
                {'cultivation_types': reset_value},
                format='json',
            )
            self.assertEqual(reset.status_code, 200, reset.data)
            self._assert_inheriting_direct_sowing(reset.data)

    def test_general_crop_defaults_empty_while_unlinked_variety_leaves_empty_to_inherit(self):
        unlinked_general = Crop.objects.create(
            name='Radieschen',
            variety='',
            project=self.project,
            crop_species=None,
            cultivation_types=['direct_sowing'],
            cultivation_type='direct_sowing',
        )
        unlinked = Crop.objects.create(
            name='Radieschen',
            variety='Sora',
            project=self.project,
            crop_species=None,
            cultivation_types=['pre_cultivation'],
            cultivation_type='pre_cultivation',
        )
        for empty_val in ([], None):
            general_response = self.client.patch(
                f'/openfarmplanner/api/crops/{self.general.pk}/',
                {'cultivation_types': empty_val},
                format='json',
            )
            self.assertEqual(general_response.status_code, 200, general_response.data)
            self.assertEqual(general_response.data['cultivation_types'], ['pre_cultivation'])
            self.assertEqual(general_response.data['cultivation_type'], 'pre_cultivation')

            variety_response = self.client.patch(
                f'/openfarmplanner/api/crops/{unlinked.pk}/',
                {'cultivation_types': empty_val},
                format='json',
            )
            self.assertEqual(variety_response.status_code, 200, variety_response.data)
            self.assertEqual(variety_response.data['general_crop'], unlinked_general.pk)
            self.assertEqual(variety_response.data['cultivation_types'], [])
            self.assertEqual(variety_response.data['cultivation_type'], '')
            self.assertEqual(
                variety_response.data['effective_values']['cultivation_types'],
                ['direct_sowing'],
            )
            self.assertIn('cultivation_types', variety_response.data['inherited_fields'])

    def test_model_clean_keeps_empty_on_any_variety_and_defaults_on_general(self):
        self.variety.growth_duration_days = 100
        self.variety.clean()
        self.assertEqual(self.variety.cultivation_types, [])
        self.assertEqual(self.variety.cultivation_type, '')

        general_clean = Crop(
            name='Kürbis',
            variety='',
            project=self.project,
            cultivation_types=[],
            cultivation_type='',
        )
        general_clean.clean()
        self.assertEqual(general_clean.cultivation_types, ['pre_cultivation'])
        self.assertEqual(general_clean.cultivation_type, 'pre_cultivation')

        unlinked_clean = Crop(
            name='Kürbis',
            variety='Hokkaido',
            project=self.project,
            crop_species=None,
            cultivation_types=[],
            cultivation_type='',
        )
        unlinked_clean.clean()
        self.assertEqual(unlinked_clean.cultivation_types, [])
        self.assertEqual(unlinked_clean.cultivation_type, '')

    def test_seed_rate_validation_uses_effective_inherited_cultivation_types(self):
        url = f'/openfarmplanner/api/crops/{self.variety.pk}/'
        valid = self.client.patch(
            url,
            {
                'seed_rate_direct_value': 2.5,
                'seed_rate_direct_unit': 'g_per_m2',
                'seed_rate_by_cultivation': {
                    'direct_sowing': {'value': 2.5, 'unit': 'g_per_m2'},
                },
            },
            format='json',
        )
        self.assertEqual(valid.status_code, 200, valid.data)
        self._assert_inheriting_direct_sowing(valid.data)

        # Model clean also validates seed rates against effective inherited types.
        self.variety.refresh_from_db()
        self.variety.clean()

        # Mismatched cultivation method is rejected against inherited direct_sowing.
        mismatched = self.client.patch(
            url,
            {
                'seed_rate_by_cultivation': {
                    'pre_cultivation': {'value': 1, 'unit': 'seeds_per_plant'},
                },
            },
            format='json',
        )
        self.assertEqual(mismatched.status_code, 400)
        self.assertIn('seed_rate_by_cultivation', mismatched.data)

        # Missing unit for an inherited direct_sowing rate is still caught.
        missing_unit = self.client.patch(
            url,
            {
                'seed_rate_direct_value': 3.0,
                'seed_rate_direct_unit': '',
            },
            format='json',
        )
        self.assertEqual(missing_unit.status_code, 400)
        self.assertIn('seed_rate_direct_unit', missing_unit.data)

    def test_reimporting_inheriting_variety_without_cultivation_types_is_change_free(self):
        preview = self.client.post(
            '/openfarmplanner/api/crop-imports/preview/',
            {
                'items': [
                    {
                        'name': 'Karotte',
                        'variety': 'Rodelika',
                    },
                ],
            },
            format='json',
        )
        self.assertEqual(preview.status_code, 200, preview.data)
        row = preview.data['items'][0]
        self.assertEqual(row['action'], 'skip')
        self.assertFalse(any(field['changes_existing'] for field in row['fields']))

