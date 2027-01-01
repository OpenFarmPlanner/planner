import { useMemo, useRef, useState } from 'react';
import { cropAPI } from '../api/api';
import type { Crop, CropSupplierData } from '../api/types';
import { useTranslation } from '../i18n';
import { buildCropSavePayload, mapSupplierDataRowToInput } from '../pages/cropsSaveUtils';
import { CropForm } from './CropForm';
import { formatCropDisplayName } from './cropDisplay';
import { DuplicateSupplierOfferError, getDuplicateSupplierEntryIndexes } from './supplierOfferEntries';
import { toOfferDraftRow, type OpenedSupplierOffer } from './supplierOfferSwitch';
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
  offers: readonly CropSupplierData[],
  opened: readonly OpenedSupplierOffer[],
): CropSupplierData[] => (
  offers.filter((row) => !opened.some((item) => item.offer.id === row.id))
);

const buildOfferDraft = (crop: Crop, offer: CropSupplierData | undefined, defaultCurrency: string | undefined): Crop => ({
  ...crop,
  supplier_data: [toOfferDraftRow(offer ?? { supplier_name_input: '', packaging_sizes: [] }, defaultCurrency)],
});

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
  const [savedOffers, setSavedOffers] = useState<CropSupplierData[]>(() => crop.supplier_data ?? []);
  // The saved offers the dialog edits: the requested one, and any the user moves to by choosing its supplier.
  const [opened, setOpened] = useState<OpenedSupplierOffer[]>(() => (
    offer ? [{ offer, loaded: draftCrop.supplier_data![0], bySupplierChoice: false }] : []
  ));
  const otherOffers = useMemo(() => getOtherOffers(savedOffers, opened), [savedOffers, opened]);
  const [editError, setEditError] = useState('');
  // A read while saving that the page does not know yet, handed on when the dialog closes unsaved.
  const unreportedRead = useRef<Crop | null>(null);

  const closeEditor = () => {
    if (unreportedRead.current) onSaved(unreportedRead.current);
    onClose();
  };

  const saveOffer = async (draft: Crop) => {
    if (crop.id === undefined) return;
    setEditError('');
    // Supplier writes replace the collection. Merge into a fresh read so an
    // independently added offer or unrelated crop edit is preserved.
    const latest = (await cropAPI.get(crop.id)).data;
    unreportedRead.current = latest;
    const existing = latest.supplier_data ?? [];
    const changedElsewhere = opened.some(({ offer: openedOffer }) => {
      const current = existing.find((row) => row.id === openedOffer.id);
      return !current || JSON.stringify(mapSupplierDataRowToInput(current))
        !== JSON.stringify(mapSupplierDataRowToInput(openedOffer));
    });
    if (changedElsewhere) {
      setEditError(t('supplierData.changed'));
      throw new Error('Supplier offer changed while editing');
    }
    const latestOtherOffers = getOtherOffers(existing, opened);
    const duplicates = getDuplicateSupplierEntryIndexes(draft.supplier_data ?? [], latestOtherOffers);
    if (duplicates.size > 0) {
      setSavedOffers(existing);
      throw new DuplicateSupplierOfferError([...duplicates]);
    }
    const replacement = buildCropSavePayload(draft).supplier_data_input ?? [];
    const remaining = latestOtherOffers.map(mapSupplierDataRowToInput);
    const response = await cropAPI.updateSupplierData(crop.id, [...remaining, ...replacement]);
    unreportedRead.current = null;
    onSaved(response.data);
    onClose();
  };

  return <CropForm crop={draftCrop} crops={crops} section="supplierData"
    otherSupplierOffers={otherOffers}
    openedSupplierOffers={opened}
    onOpenedSupplierOffersChange={setOpened}
    saveErrorOverride={editError}
    defaultOfferCurrency={defaultOfferCurrency}
    formKind={crop.variety?.trim() ? 'variety' : 'crop'}
    title={t('form.supplierDataSectionTitle')}
    subtitle={formatCropDisplayName(crop)}
    onCancel={closeEditor} onSave={saveOffer} />;
}
