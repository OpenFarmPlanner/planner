import { useState } from 'react';
import { cropAPI } from '../api/api';
import type { Crop, CropSupplierData } from '../api/types';
import { useTranslation } from '../i18n';
import { buildCropSavePayload, mapSupplierDataRowToInput } from '../pages/cropsSaveUtils';
import { CropForm } from './CropForm';
import { formatCropDisplayName } from './cropDisplay';
import { DuplicateSupplierOfferError, getDuplicateSupplierEntryIndexes } from './supplierOfferEntries';
import { useDefaultOfferCurrency } from './useDefaultOfferCurrency';

interface CropSupplierOfferEditorProps {
  crop: Crop;
  crops: Crop[];
  /** The offer to edit; without one the editor starts a new draft. */
  offer?: CropSupplierData;
  onSaved: (crop: Crop) => void;
  /** Called after a successful save and on cancel. */
  onClose: () => void;
}

const getOtherOffers = (
  offers: readonly CropSupplierData[] | undefined,
  editingOfferId: number | undefined,
): CropSupplierData[] => (
  (offers ?? []).filter((row) => editingOfferId === undefined || row.id !== editingOfferId)
);

const buildOfferDraft = (crop: Crop, offer: CropSupplierData | undefined, defaultCurrency: string | undefined): Crop => {
  const draft = offer ?? { supplier_name_input: '', packaging_sizes: [] };
  const packageCurrency = draft.package_currency || defaultCurrency;
  return {
    ...crop,
    supplier_data: [{ ...draft, ...(packageCurrency ? { package_currency: packageCurrency } : {}) }],
  };
};

/**
 * The dedicated editor for one crop-specific supplier offer, shared by crop
 * details and Seed demand. It edits only the requested offer (or a new draft)
 * plus any rows added in the dialog and merges them into a fresh read, so
 * independently changed offers and crop fields are never overwritten.
 */
export function CropSupplierOfferEditor({ crop, crops, offer, onSaved, onClose }: CropSupplierOfferEditorProps) {
  const { t } = useTranslation('crops');
  const defaultOfferCurrency = useDefaultOfferCurrency();
  const [draftCrop] = useState(() => buildOfferDraft(crop, offer, defaultOfferCurrency));
  const [otherOffers, setOtherOffers] = useState<CropSupplierData[]>(
    () => getOtherOffers(crop.supplier_data, offer?.id),
  );
  const [editError, setEditError] = useState('');

  const saveOffer = async (draft: Crop) => {
    if (crop.id === undefined) return;
    setEditError('');
    // Supplier writes replace the collection. Merge into a fresh read so an
    // independently added offer or unrelated crop edit is preserved.
    const latest = (await cropAPI.get(crop.id)).data;
    const existing = latest.supplier_data ?? [];
    if (offer?.id !== undefined) {
      const current = existing.find((row) => row.id === offer.id);
      if (!current || JSON.stringify(mapSupplierDataRowToInput(current))
        !== JSON.stringify(mapSupplierDataRowToInput(offer))) {
        setEditError(t('supplierData.changed'));
        throw new Error('Supplier offer changed while editing');
      }
    }
    const latestOtherOffers = getOtherOffers(existing, offer?.id);
    const duplicates = getDuplicateSupplierEntryIndexes(draft.supplier_data ?? [], latestOtherOffers);
    if (duplicates.size > 0) {
      setOtherOffers(latestOtherOffers);
      throw new DuplicateSupplierOfferError([...duplicates]);
    }
    const replacement = buildCropSavePayload(draft).supplier_data_input ?? [];
    const remaining = existing.filter((row) => row.id !== offer?.id).map(mapSupplierDataRowToInput);
    const response = await cropAPI.updateSupplierData(crop.id, [...remaining, ...replacement]);
    onSaved(response.data);
    onClose();
  };

  return <CropForm crop={draftCrop} crops={crops} section="supplierData"
    otherSupplierOffers={otherOffers}
    saveErrorOverride={editError}
    defaultOfferCurrency={defaultOfferCurrency}
    formKind={crop.variety?.trim() ? 'variety' : 'crop'}
    title={t('form.supplierDataSectionTitle')}
    subtitle={formatCropDisplayName(crop)}
    onCancel={onClose} onSave={saveOffer} />;
}
