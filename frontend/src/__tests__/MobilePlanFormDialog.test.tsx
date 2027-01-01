import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentProps, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { TFunction } from "i18next";

import { MobilePlanFormDialog } from "../components/planting-plans/MobilePlanFormDialog";
import { planFormHarvestStart, planFormMissingGrowthDurationType, plantingDateFromHarvestStart, validatePlanForm, type PlanFormField, type PlanFormFieldErrors } from "../pages/planFormRules";
import { buildMobileCreateForm, type MobileCreateFormState } from "../pages/plantingPlansUtils";
import type { Crop, PlantingPlan } from "../api/types";
import { planPlantDensity } from "../planting-plans/plantDensity";
import { harvestStartLockText } from "../planting-plans/plantingPlanLockedCells";
import {
  getPlanPropagationInfo,
  getPlanSowingSchedule,
  getPlantingDateFromSowingDate as resolvePlantingDateFromSowingDate,
} from "../pages/planSowingDate";
import { parseEditableDateText, toIsoDateString, formatEditableDate } from "../components/data-grid/dateEditCellUtils";
import { useHarvestOverlapCheck, useTimingWindowCheck } from "../components/planting-plans/rotation/useRotationQueries";
import { useTranslation } from "../i18n";
import { translatePage } from "../test-utils/translatePage";

vi.mock("../components/planting-plans/rotation/useRotationQueries", async (importOriginal) => {
  const original = await importOriginal<typeof import("../components/planting-plans/rotation/useRotationQueries")>();
  return {
    ...original,
    useHarvestOverlapCheck: vi.fn(original.useHarvestOverlapCheck),
    useTimingWindowCheck: vi.fn(original.useTimingWindowCheck),
  };
});

const anzuchtCrop: Crop = {
  id: 1, name: "Tomate", cultivation_types: ["pre_cultivation"], propagation_duration_days: 20, growth_duration_pre_cultivation_days: 60,
};
const anzuchtCropWithoutDuration: Crop = { id: 2, name: "Mystery", cultivation_types: ["pre_cultivation"] };
const directCrop: Crop = { id: 3, name: "Karotte", cultivation_types: ["direct_sowing"] };
const methodFields = {
  growth_duration_days: null, harvest_duration_days: null, propagation_duration_days: null,
  row_spacing_cm: null, distance_within_row_cm: null, timing_windows: [], inherited: false,
};
const onionCrop: Crop = {
  id: 4, name: "Zwiebel", cultivation_types: ["pre_cultivation", "direct_sowing"], propagation_duration_days: 30,
  effective_growing_methods: [
    { ...methodFields, id: 41, name: "Säzwiebel", cultivation_type: "direct_sowing", growth_duration_days: 140 },
    { ...methodFields, id: 42, name: "Pflanzzwiebel", cultivation_type: "pre_cultivation", propagation_duration_days: 50 },
  ],
};
const inheritingVariety: Crop = {
  id: 5, name: "Karotte", variety: "Nantaise", cultivation_type: "", cultivation_types: [],
  effective_values: { cultivation_type: "direct_sowing", cultivation_types: ["direct_sowing"] },
};
/** Its one growth duration is for transplanting, the default type (#3500). */
const lettuceCrop: Crop = {
  id: 6, name: "Salat", cultivation_type: "pre_cultivation", cultivation_types: ["pre_cultivation", "direct_sowing"],
  growth_duration_pre_cultivation_days: 60,
  effective_growing_methods: [
    { ...methodFields, id: 61, name: "Gesät", cultivation_type: "direct_sowing", growth_duration_days: 75 },
  ],
};
const eitherWayCrop: Crop = { id: 7, name: "Rettich", cultivation_types: ["direct_sowing", "pre_cultivation"] };
const crops: Crop[] = [
  anzuchtCrop, anzuchtCropWithoutDuration, directCrop, onionCrop, inheritingVariety, lettuceCrop, eitherWayCrop,
];

const findCrop = (form: MobileCreateFormState): Crop | undefined =>
  crops.find((item) => item.id === Number(form.crop));

const getSowingDateDisabledReason = (form: MobileCreateFormState): string | null => {
  const info = getPlanPropagationInfo(form, findCrop(form));
  if (info.isPurchasedTransplant) {
    return "Keine eigene Anzucht, die Pflanzen werden zugekauft.";
  }
  return info.isPreCultivation && info.propagationDurationDays === null
    ? "Nicht berechenbar, da für diese Kultur keine Anzuchtdauer hinterlegt ist."
    : null;
};

const getSowingDateFromPlantingDate = (form: MobileCreateFormState): string => {
  const plantingDateIso = toIsoDateString(parseEditableDateText(form.planting_date));
  if (!plantingDateIso) {
    return "";
  }
  const schedule = getPlanSowingSchedule({ ...form, planting_date: plantingDateIso }, findCrop(form));
  return formatEditableDate(schedule?.sowingDate ?? null);
};

const getPlantingDateFromSowingDate = (form: MobileCreateFormState): string => {
  const sowingDateIso = toIsoDateString(parseEditableDateText(form.sowing_date));
  if (!sowingDateIso) {
    return form.planting_date;
  }
  return formatEditableDate(resolvePlantingDateFromSowingDate(sowingDateIso, form, findCrop(form)));
};

const initialForm: MobileCreateFormState = {
  crop: "1",
  bed: "101",
  cultivation_type: "pre_cultivation",
  sowing_date: "12.07.2026",
  planting_date: "1.8.2026",
  area_m2: "",
  plants_count: "",
  notes: "",
};

function renderDialog(
  form: MobileCreateFormState = initialForm,
  options: {
    plantsFromRows?: boolean;
    getPlantDensity?: ComponentProps<typeof MobilePlanFormDialog>["getPlantDensity"];
    getRecalculatedValues?: ComponentProps<typeof MobilePlanFormDialog>["getRecalculatedValues"];
    placementAreaSqm?: number | null;
    bedOptions?: { value: string | number; label: string; historicalSuffix?: string }[];
    rotation?: ComponentProps<typeof MobilePlanFormDialog>["rotation"];
    cropHelperText?: string;
    plantingDateHelperText?: string;
    error?: string;
    errorAction?: ReactNode;
    fieldErrors?: PlanFormFieldErrors;
    invalidFocusSeq?: number;
    submitting?: boolean;
    onSubmit?: () => void;
    validateWithRules?: boolean;
    withHarvestStart?: boolean;
    plan?: PlantingPlan;
    placementParcelId?: number;
    getRecommendedPeriodHints?: ComponentProps<typeof MobilePlanFormDialog>["getRecommendedPeriodHints"];
    isEdit?: boolean;
  } = {},
) {
  const onSubmitSpy = options.onSubmit ?? vi.fn();

  function Wrapper() {
    const { t } = useTranslation(["plantingPlans", "common", "fields"]);
    const [currentForm, setCurrentForm] = useState(form);
    const [fieldErrors, setFieldErrors] = useState<PlanFormFieldErrors>(options.fieldErrors ?? {});
    const [invalidFocusSeq, setInvalidFocusSeq] = useState(options.invalidFocusSeq ?? 0);

    const runValidation = (candidate: MobileCreateFormState) =>
      validatePlanForm(
        candidate,
        findCrop(candidate),
        { bounds: { startLabel: "1.1.2026", endLabel: "31.12.2026" }, contains: (iso) => Boolean(iso && iso >= "2026-01-01" && iso <= "2026-12-31") },
        "de-DE",
        t as unknown as TFunction,
        { plantsFromRows: options.plantsFromRows },
      );

    const setForm: typeof setCurrentForm = (updater) => {
      const next = typeof updater === "function" ? updater(currentForm) : updater;
      setCurrentForm(next);
      if (options.validateWithRules && Object.keys(fieldErrors).length > 0) {
        const latest = runValidation(next);
        const remaining: PlanFormFieldErrors = {};
        for (const field of Object.keys(fieldErrors) as PlanFormField[]) {
          if (latest.fieldErrors[field]) remaining[field] = latest.fieldErrors[field];
        }
        setFieldErrors(remaining);
      }
    };

    const handleSubmit = () => {
      if (options.validateWithRules) {
        const { fieldErrors: nextErrors } = runValidation(currentForm);
        setFieldErrors(nextErrors);
        if (Object.keys(nextErrors).length > 0) {
          setInvalidFocusSeq((seq) => seq + 1);
          return;
        }
      }
      onSubmitSpy();
    };

    return (
      <MobilePlanFormDialog
        open
        isEdit={options.isEdit ?? false}
        form={currentForm}
        setForm={setForm}
        error={options.error ?? ""}
        errorAction={options.errorAction}
        fieldErrors={options.validateWithRules ? fieldErrors : options.fieldErrors}
        invalidFocusSeq={options.validateWithRules ? invalidFocusSeq : options.invalidFocusSeq}
        cropOptions={[
          { value: "1", label: "Tomate (Moneymaker)" },
          { value: "2", label: "Mystery" },
          { value: "3", label: "Karotte" },
          { value: "4", label: "Zwiebel" },
          { value: "5", label: "Möhre (Nantaise)" },
          { value: "6", label: "Salat" },
        ]}
        findCrop={(cropId) => crops.find((item) => item.id === Number(cropId))}
        cropHelperText={options.cropHelperText}
        bedOptions={options.bedOptions ?? [{ value: "101", label: "Parzelle | Beet" }]}
        rotation={options.rotation}
        cultivationTypeOptions={[
          { value: "pre_cultivation", label: "Vorkultur", shortLabel: "Vorkultur" },
          { value: "direct_sowing", label: "Direktsaat", shortLabel: "Direktsaat" },
          { value: "purchased_transplant", label: "Pflanzung mit gekauften Pflanzen", shortLabel: "Pfl. Zukauf" },
        ]}
        planningTypeOptions={[
          { value: "single_cycle", label: "Satzkultur" },
          { value: "perennial", label: "Dauerkultur" },
        ]}
        getCropPlanningType={(cropId) => (cropId === "2" ? "perennial" : cropId ? "single_cycle" : "")}
        numberLocale="de-DE"
        plantingDateHelperText={options.plantingDateHelperText}
        getPlantDensity={options.getPlantDensity ?? (() => null)}
        getRecalculatedValues={options.getRecalculatedValues}
        plantsFromRows={options.plantsFromRows}
        placementAreaSqm={options.placementAreaSqm}
        placementParcelId={options.placementParcelId}
        getRecommendedPeriodHints={options.getRecommendedPeriodHints}
        getSowingDateDisabledReason={getSowingDateDisabledReason}
        getSowingDateFromPlantingDate={getSowingDateFromPlantingDate}
        getPlantingDateFromSowingDate={getPlantingDateFromSowingDate}
        getHarvestStart={options.withHarvestStart ? (candidate) => {
          const harvest = planFormHarvestStart(candidate, findCrop(candidate), options.plan, "de");
          return harvest && {
            value: harvest.value,
            disabledReason: harvest.lock && harvestStartLockText(harvest.lock, t as unknown as TFunction),
          };
        } : undefined}
        getMissingGrowthDurationType={(candidate) => planFormMissingGrowthDurationType(candidate, crops, options.plan, "de")}
        getPlantingDateFromHarvestStart={(candidate) => plantingDateFromHarvestStart(candidate, findCrop(candidate), "de")}
        onLinkedFieldEdited={vi.fn()}
        onClose={vi.fn()}
        onSubmit={handleSubmit}
        submitting={options.submitting}
      />
    );
  }

  const view = render(<Wrapper />);
  const setSubmitting = (submitting: boolean): void => {
    options.submitting = submitting;
    view.rerender(<Wrapper />);
  };
  return { ...view, onSubmitSpy, setSubmitting };
}

describe("MobilePlanFormDialog", () => {
  it("offers plain cultivation types for a crop without methods (#2912)", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole("combobox", { name: "Anbauart" }));
    expect(screen.getAllByRole("option").some((option) => option.textContent?.includes("·"))).toBe(false);
  });

  const offeredTypes = async (form: MobileCreateFormState): Promise<(string | null)[]> => {
    renderDialog(form);
    await userEvent.setup().click(screen.getByRole("combobox", { name: "Anbauart" }));
    return screen.getAllByRole("option").map((option) => option.textContent);
  };

  it.each([
    ["a direct-sown crop", { crop: "3", cultivation_type: "direct_sowing" as const }, ["Direktsaat"]],
    ["a variety inheriting direct sowing", { crop: "5", cultivation_type: "direct_sowing" as const }, ["Direktsaat"]],
    ["a transplanted crop", { crop: "1", cultivation_type: "pre_cultivation" as const }, ["Vorkultur", "Pflanzung mit gekauften Pflanzen"]],
    ["a stored type the crop no longer allows", { crop: "3", cultivation_type: "pre_cultivation" as const }, ["Vorkultur", "Direktsaat"]],
    ["no crop yet", { crop: "", cultivation_type: "" as const }, ["Vorkultur", "Direktsaat", "Pflanzung mit gekauften Pflanzen"]],
  ])("offers the cultivation types of %s (#3512)", async (_case, values, expected) => {
    expect((await offeredTypes({ ...initialForm, ...values })).sort()).toEqual([...expected].sort());
  });

  it("shows one date field for a direct sowing and both for a home-raised transplant (#3208)", async () => {
    const user = userEvent.setup();
    renderDialog({
      ...initialForm, crop: "4", cultivation_type: "direct_sowing", sowing_date: "1.8.2026", planting_date: "1.8.2026",
    });

    expect(screen.getByRole("textbox", { name: "Aussaattermin" })).toHaveValue("1.8.2026");
    expect(screen.queryByRole("textbox", { name: "Pflanztermin" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("combobox", { name: "Anbauart" }));
    await user.click(screen.getAllByRole("option", { name: /· Pflanzzwiebel$/ })[0]);

    expect(screen.getByRole("textbox", { name: "Pflanztermin" })).toHaveValue("1.8.2026");
    expect(screen.getByRole("textbox", { name: "Aussaattermin" })).toHaveValue("12.06.2026");
  });

  it("describes each planned date field with its recommended period (#3209)", () => {
    renderDialog(initialForm, {
      plantingDateHelperText: "Saison 2026",
      getRecommendedPeriodHints: () => ({ sowing: "Empfohlen: März", planting: "Empfohlen: Mai" }),
    });

    expect(screen.getByRole("textbox", { name: "Aussaattermin" })).toHaveAccessibleDescription("Empfohlen: März");
    expect(screen.getByRole("textbox", { name: "Pflanztermin" }))
      .toHaveAccessibleDescription("Empfohlen: Mai Saison 2026");
  });

  it("keeps the recommended period beside a field error (#3209)", () => {
    renderDialog(initialForm, {
      fieldErrors: { sowing_date: "Ungültig" },
      getRecommendedPeriodHints: () => ({ sowing: "Empfohlen: März" }),
    });

    expect(screen.getByRole("textbox", { name: "Aussaattermin" }))
      .toHaveAccessibleDescription("Ungültig Empfohlen: März");
  });

  it("shows no recommended period for a recorded start (#3209)", () => {
    renderDialog({ ...initialForm, records_actual_start: true }, {
      getRecommendedPeriodHints: () => ({ sowing: "Empfohlen: März", planting: "Empfohlen: Mai" }),
    });

    expect(screen.queryByText(/Empfohlen/)).not.toBeInTheDocument();
  });

  it("checks and recommends against the parcel of a plan without a bed (#3209)", () => {
    const getRecommendedPeriodHints = vi.fn(() => ({}));
    renderDialog({ ...initialForm, bed: "" }, { placementParcelId: 7, getRecommendedPeriodHints });

    expect(getRecommendedPeriodHints).toHaveBeenLastCalledWith(expect.anything(), { parcelId: 7 });
    expect(vi.mocked(useTimingWindowCheck).mock.lastCall?.[4]).toEqual({ parcelId: 7 });
  });

  it("chooses cultivation type and growing method in one field (#2912)", async () => {
    const user = userEvent.setup();
    renderDialog({ ...initialForm, crop: "4", sowing_date: "" });

    expect(screen.queryByRole("combobox", { name: "Anbauverfahren" })).not.toBeInTheDocument();
    const cultivationType = screen.getByRole("combobox", { name: "Anbauart" });
    await user.click(cultivationType);
    await user.click(screen.getByRole("option", { name: /· Säzwiebel$/ }));
    expect(cultivationType).toHaveTextContent("Säzwiebel");
    expect(vi.mocked(useTimingWindowCheck).mock.lastCall?.[2]).toBe("direct_sowing");
    expect(vi.mocked(useTimingWindowCheck).mock.lastCall?.[5]).toBe(41);
    expect(vi.mocked(useHarvestOverlapCheck)).toHaveBeenLastCalledWith(expect.objectContaining({ growingMethodId: 41 }));

    await user.click(cultivationType);
    await user.click(screen.getAllByRole("option", { name: /· Pflanzzwiebel$/ })[0]);
    // The method's 50 days of propagation, not the crop's 30.
    expect(screen.getByRole("textbox", { name: "Aussaattermin" })).toHaveValue("12.06.2026");

    await user.click(cultivationType);
    await user.click(screen.getAllByRole("option", { name: /· ohne Verfahren$/ })[0]);
    expect(cultivationType).not.toHaveTextContent("Pflanzzwiebel");
    expect(vi.mocked(useTimingWindowCheck).mock.lastCall?.[5]).toBeNull();
  });

  it("clears the growing method with a crop that does not offer it (#2912)", async () => {
    const user = userEvent.setup();
    renderDialog({ ...initialForm, crop: "4", cultivation_type: "direct_sowing", growing_method: "41" });

    const cultivationType = screen.getByRole("combobox", { name: "Anbauart" });
    expect(cultivationType).toHaveTextContent("Säzwiebel");
    const crop = screen.getAllByRole("combobox").find((select) => select.textContent === "Zwiebel");
    await user.click(crop!);
    await user.click(screen.getByRole("option", { name: "Karotte" }));
    expect(cultivationType).not.toHaveTextContent("Säzwiebel");
    expect(vi.mocked(useTimingWindowCheck).mock.lastCall?.[5]).toBeNull();
  });

  it("takes over the area or plant count of another method and another crop (#3227)", async () => {
    const user = userEvent.setup();
    renderDialog(
      { ...initialForm, crop: "4", cultivation_type: "direct_sowing", growing_method: "41", area_m2: "5", plants_count: "200" },
      { getRecalculatedValues: (next) => ({ plants_count: next.crop === "4" ? `${next.growing_method}0` : "" }) },
    );
    const plants = () => screen.getByRole("textbox", { name: "Pflanzen (≈)" });
    const choose = async (from: string, to: string) => {
      await user.click(screen.getAllByRole("combobox").find((select) => select.textContent?.includes(from))!);
      await user.click(screen.getByRole("option", { name: new RegExp(to) }));
    };

    await choose("Säzwiebel", "^Vorkultur · Pflanzzwiebel");
    expect(plants()).toHaveValue("420");
    await choose("Zwiebel", "Karotte");
    expect(plants()).toHaveValue("");
  });

  it("checks bed capacity with the placement's area when the placement decides the quantities", () => {
    renderDialog({ ...initialForm, area_m2: "" }, { placementAreaSqm: 3.6 });

    expect(screen.queryByRole("textbox", { name: "Fläche (m²)" })).not.toBeInTheDocument();
    expect(vi.mocked(useHarvestOverlapCheck)).toHaveBeenLastCalledWith(expect.objectContaining({ areaSqm: 3.6 }));
  });

  it.each([
    ["101", { bedId: 101 }],
    ["individual:bed:7", { bedId: 7 }],
    ["individual:field:5", { parcelId: 5 }],
    ["individual:location:3", { bedId: null }],
  ])("checks the timing windows of the growing environment of target %s", (bed, target) => {
    renderDialog({ ...initialForm, bed });
    expect(vi.mocked(useTimingWindowCheck).mock.lastCall?.[4]).toEqual(target);
  });

  it("shows a removed bed as the current value without offering it as a destination", async () => {
    const user = userEvent.setup();
    renderDialog({ ...initialForm, bed: "100" }, {
      bedOptions: [
        { value: 100, label: "Parzelle | Beet mit Frühlingsernte", historicalSuffix: "(entfernt)" },
        { value: 101, label: "Parzelle | Beet" },
      ],
    });

    const bed = screen.getAllByRole("combobox").find((select) => select.textContent?.includes("(entfernt)"));
    expect(bed).toHaveTextContent("Parzelle | Beet mit Frühlingsernte (entfernt)");
    await user.click(bed!);
    expect(screen.getByRole("option", { name: "Parzelle | Beet mit Frühlingsernte (entfernt)" }))
      .toHaveAttribute("aria-disabled", "true");
    await user.click(screen.getByRole("option", { name: "Parzelle | Beet" }));
    expect(bed).toHaveTextContent(/^Parzelle \| Beet$/);
  });

  it("wraps long bed entries, also in the closed field (#3369)", async () => {
    const user = userEvent.setup();
    const label = "Einzelpflanzen im Beet · Hofgemeinschaft › Gewächshausparzelle › Hochbeet 5";
    renderDialog({ ...initialForm, bed: "individual:bed:105" }, {
      bedOptions: [{ value: "individual:bed:105", label }],
    });

    const bed = screen.getAllByRole("combobox").find((select) => select.textContent === label)!;
    expect(bed).toHaveStyle({ whiteSpace: "normal" });
    await user.click(bed);
    expect(screen.getByRole("option", { name: label })).toHaveStyle({ whiteSpace: "normal" });
  });

  it("shows the crop's planning type until one is chosen and resets it with another crop", async () => {
    const user = userEvent.setup();
    renderDialog();

    const planningType = screen.getByRole("combobox", { name: "Planungsart" });
    expect(planningType).toHaveTextContent("Satzkultur");
    await user.click(planningType);
    await user.click(screen.getByRole("option", { name: "Dauerkultur" }));
    expect(planningType).toHaveTextContent("Dauerkultur");

    const crop = screen.getAllByRole("combobox").find((select) => select.textContent === "Tomate (Moneymaker)");
    await user.click(crop!);
    await user.click(screen.getByRole("option", { name: "Karotte" }));
    expect(planningType).toHaveTextContent("Satzkultur");
  });

  it("keeps the count of a plan with explicit rows out of the area link", () => {
    renderDialog({ ...initialForm, area_m2: "4", plants_count: "48" }, { plantsFromRows: true, getPlantDensity: () => planPlantDensity({ id: 9, name: "Dicht", plants_per_m2: 80 }, null) });

    const plants = screen.getByRole("textbox", { name: "Pflanzen (≈)" });
    expect(plants).toBeDisabled();
    expect(screen.getByText("Aus den Reihen berechnet. Ändere sie in den Details des Anbauplans.")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "Fläche (m²)" }), { target: { value: "5" } });
    expect(plants).toHaveValue("48");
  });

  it("opens a native picker for planting date and writes selected dates as German text", async () => {
    const user = userEvent.setup();
    renderDialog();

    expect(screen.getByRole("textbox", { name: "Pflanztermin" })).toHaveAttribute("inputmode", "numeric");
    expect(screen.getByRole("textbox", { name: "Fläche (m²)" })).toHaveAttribute("inputmode", "decimal");
    expect(screen.getByRole("textbox", { name: "Pflanzen (≈)" })).toHaveAttribute("inputmode", "numeric");

    const pickerInputs = document.querySelectorAll('input[type="date"]');
    const pickerInput = pickerInputs[pickerInputs.length - 1] as HTMLInputElement;
    const showPicker = vi.fn();
    pickerInput.showPicker = showPicker;

    await user.click(screen.getAllByRole("button", { name: "Kalender öffnen" }).slice(-1)[0]);
    expect(showPicker).toHaveBeenCalledTimes(1);

    fireEvent.change(pickerInput, { target: { value: "2026-08-05" } });
    expect(screen.getByRole("textbox", { name: "Pflanztermin" })).toHaveValue("05.08.2026");
  });

  describe("start of harvest (#3212)", () => {
    const field = (name: string) => screen.getByRole("textbox", { name });

    it("fills in planting and sowing date from the entered harvest start, and follows them", () => {
      renderDialog(initialForm, { withHarvestStart: true });
      expect(field("Erntebeginn")).toHaveValue("30.09.2026");

      fireEvent.change(field("Erntebeginn"), { target: { value: "10.08.2026" } });
      expect(field("Pflanztermin")).toHaveValue("11.06.2026");
      expect(field("Aussaattermin")).toHaveValue("22.05.2026");

      fireEvent.change(field("Pflanztermin"), { target: { value: "12.06.2026" } });
      expect(field("Erntebeginn")).toHaveValue("11.08.2026");
      fireEvent.change(field("Aussaattermin"), { target: { value: "22.05.2026" } });
      expect(field("Erntebeginn")).toHaveValue("10.08.2026");
    });

    it("takes the date from the calendar picker", () => {
      renderDialog(initialForm, { withHarvestStart: true });
      const picker = field("Erntebeginn").closest(".MuiFormControl-root")!.parentElement!
        .querySelector('input[type="date"]')!;
      fireEvent.change(picker, { target: { value: "2026-08-10" } });
      expect(field("Erntebeginn")).toHaveValue("10.08.2026");
      expect(field("Pflanztermin")).toHaveValue("11.06.2026");
    });

    it("moves the one date of a direct sowing by the growing method's duration", () => {
      renderDialog({
        ...initialForm, crop: "4", cultivation_type: "direct_sowing", growing_method: "41", planting_date: "", sowing_date: "",
      }, { withHarvestStart: true });
      fireEvent.change(field("Erntebeginn"), { target: { value: "10.08.2026" } });
      expect(field("Aussaattermin")).toHaveValue("23.03.2026");
    });

    it("keeps the entered harvest start with another crop, and lets it go with a crop without a growth duration", async () => {
      const user = userEvent.setup();
      const choose = async (from: string, to: string) => {
        await user.click(screen.getAllByRole("combobox").find((select) => select.textContent === from)!);
        await user.click(screen.getByRole("option", { name: to }));
      };
      renderDialog({ ...initialForm, crop: "4", cultivation_type: "direct_sowing", growing_method: "41" }, { withHarvestStart: true });
      fireEvent.change(field("Erntebeginn"), { target: { value: "10.08.2026" } });
      await choose("Zwiebel", "Tomate (Moneymaker)");
      expect(field("Erntebeginn")).toHaveValue("10.08.2026");
      // Tomate is raised on the farm, so it takes that type and its own sowing date (#3311).
      expect(field("Pflanztermin")).toHaveValue("11.06.2026");
      expect(field("Aussaattermin")).toHaveValue("22.05.2026");

      await choose("Tomate (Moneymaker)", "Karotte");
      expect(field("Aussaattermin")).toHaveValue("11.06.2026");
      expect(field("Erntebeginn")).toBeDisabled();
      expect(field("Erntebeginn")).toHaveValue("");
      expect(field("Erntebeginn")).toHaveAccessibleDescription(/keine Wachstumsdauer/);
    });

    it("names a growth duration meant for the other cultivation type while the form changes (#3500)", async () => {
      const user = userEvent.setup();
      const note = () => screen.queryByTestId("growth-duration-alert");
      const chooseType = async (option: RegExp) => {
        await user.click(screen.getByRole("combobox", { name: "Anbauart" }));
        await user.click(screen.getByRole("option", { name: option }));
      };
      renderDialog({ ...initialForm, crop: "6" }, { withHarvestStart: true });
      expect(note()).toBeNull();

      await chooseType(/^Direktsaat · ohne/);
      expect(note()).toHaveTextContent(
        "Der Erntebeginn ist mit der Wachstumsdauer für Pflanzung berechnet. In der Kultur fehlt die Wachstumsdauer für Direktsaat.",
      );
      expect(field("Erntebeginn")).toHaveValue("30.09.2026");

      await chooseType(/· Gesät$/);
      expect(note()).toBeNull();
      await chooseType(/^Direktsaat · ohne/);
      expect(note()).not.toBeNull();
      fireEvent.change(field("Aussaattermin"), { target: { value: "" } });
      expect(note()).toBeNull();
    });

    it("leaves the growth duration out of a plan with a fixed harvest date (#3500)", () => {
      renderDialog({ ...initialForm, crop: "6", cultivation_type: "direct_sowing" }, {
        withHarvestStart: true, plan: { crop: 6, planting_date: "2026-08-01", harvest_date: "2026-09-30", harvest_date_is_explicit: true },
      });
      expect(screen.queryByTestId("growth-duration-alert")).toBeNull();
    });

    it.each([
      ["a fixed harvest date", { harvest_date_is_explicit: true }, /^Der Erntetermin ist fest eingetragen\./],
      ["a recorded planting", { actual_transplanting_date: "2026-08-02" }, /^Der Erntebeginn lässt sich nicht mehr verschieben/],
    ])("is disabled and explained for %s", (_label, values, reason) => {
      renderDialog(initialForm, {
        withHarvestStart: true, plan: { crop: 1, planting_date: "2026-08-01", harvest_date: "2026-09-30", ...values },
      });
      expect(field("Erntebeginn")).toBeDisabled();
      expect(field("Erntebeginn")).toHaveValue("30.09.2026");
      expect(field("Erntebeginn")).toHaveAccessibleDescription(reason);
    });

    it("reports an unreadable date at the field and a planting date outside the season at the planting date", async () => {
      const user = userEvent.setup();
      const { onSubmitSpy } = renderDialog(initialForm, { withHarvestStart: true, validateWithRules: true });
      fireEvent.change(field("Erntebeginn"), { target: { value: "10.x" } });
      await user.click(screen.getByRole("button", { name: "Hinzufügen" }));
      expect(field("Erntebeginn")).toHaveAccessibleDescription(/Datum/);
      expect(field("Erntebeginn")).toBeInvalid();

      fireEvent.change(field("Erntebeginn"), { target: { value: "10.01.2026" } });
      await user.click(screen.getByRole("button", { name: "Hinzufügen" }));
      expect(field("Erntebeginn")).toBeValid();
      expect(field("Pflanztermin")).toHaveValue("11.11.2025");
      expect(field("Pflanztermin")).toHaveAccessibleDescription(/1\.1\.2026.*31\.12\.2026/);
      expect(onSubmitSpy).not.toHaveBeenCalled();
    });

    it("is left out for a perennial", async () => {
      const user = userEvent.setup();
      renderDialog(initialForm, { withHarvestStart: true });
      await user.click(screen.getByRole("combobox", { name: "Planungsart" }));
      await user.click(screen.getByRole("option", { name: "Dauerkultur" }));
      expect(screen.queryByRole("textbox", { name: "Erntebeginn" })).not.toBeInTheDocument();
    });
  });

  it("recomputes the planting date from an edited sowing date for Anzucht", () => {
    renderDialog();

    const sowingField = screen.getByRole("textbox", { name: "Aussaattermin" });
    fireEvent.change(sowingField, { target: { value: "01.07.2026" } });

    expect(sowingField).toHaveValue("01.07.2026");
    // 20 days of propagation duration later.
    expect(screen.getByRole("textbox", { name: "Pflanztermin" })).toHaveValue("21.07.2026");
  });

  it("recomputes the sowing date from an edited planting date for Anzucht", () => {
    renderDialog();

    const plantingField = screen.getByRole("textbox", { name: "Pflanztermin" });
    fireEvent.change(plantingField, { target: { value: "21.08.2026" } });

    expect(plantingField).toHaveValue("21.08.2026");
    expect(screen.getByRole("textbox", { name: "Aussaattermin" })).toHaveValue("01.08.2026");
  });

  it("keeps a direct sowing's date when the cultivation type changes (#3208)", async () => {
    const user = userEvent.setup();
    renderDialog({ ...initialForm, crop: "7", cultivation_type: "direct_sowing" });

    fireEvent.change(screen.getByRole("textbox", { name: "Aussaattermin" }), { target: { value: "10.09.2026" } });
    await user.click(screen.getByRole("combobox", { name: "Anbauart" }));
    await user.click(screen.getByRole("option", { name: "Vorkultur" }));

    expect(screen.getByRole("textbox", { name: "Pflanztermin" })).toHaveValue("10.09.2026");
  });

  it("disables the sowing date field and shows a helper text when the crop has no propagation duration", () => {
    renderDialog({ ...initialForm, crop: "2", cultivation_type: "pre_cultivation" });

    const sowingField = screen.getByRole("textbox", { name: "Aussaattermin" });
    expect(sowingField).toBeDisabled();
    expect(screen.getByText("Nicht berechenbar, da für diese Kultur keine Anzuchtdauer hinterlegt ist.")).toBeInTheDocument();
  });

  it("leaves the sowing date empty and explains why for bought-in plants", () => {
    renderDialog({ ...initialForm, crop: "1", cultivation_type: "purchased_transplant", planting_date: "01.05.2026" });

    const sowingField = screen.getByRole("textbox", { name: "Aussaattermin" });
    expect(sowingField).toBeDisabled();
    expect(screen.getByText("Keine eigene Anzucht, die Pflanzen werden zugekauft.")).toBeInTheDocument();
  });

  it("uses a noValidate form, opens without errors, shows all field errors on submit, preserves helper text, focuses first invalid, and clears on fix (#2711)", async () => {
    const user = userEvent.setup();
    const { onSubmitSpy } = renderDialog(
      {
        crop: "",
        bed: "",
        cultivation_type: "direct_sowing",
        sowing_date: "",
        planting_date: "",
        area_m2: "viel",
        plants_count: "",
        notes: "",
      },
      {
        validateWithRules: true,
        cropHelperText: "Kulturhinweis bleibt sichtbar",
        plantingDateHelperText: "Innerhalb der Saison: 1.1.2026 – 31.12.2026",
      },
    );

    const dialog = screen.getByRole("dialog");
    const form = dialog.querySelector("form");
    expect(form).not.toBeNull();
    expect(form).toHaveAttribute("novalidate");

    const cropSelect = screen.getByRole("combobox", { name: "Kultur (Sorte)" });
    const bedSelect = screen.getByRole("combobox", { name: "Beet" });
    const plantingInput = screen.getByRole("textbox", { name: "Aussaattermin" });
    const areaInput = screen.getByRole("textbox", { name: "Fläche (m²)" });
    const submitButton = screen.getByRole("button", { name: "Hinzufügen" });

    // Nothing is red on open and submit stays enabled.
    expect(cropSelect).not.toHaveAttribute("aria-invalid", "true");
    expect(bedSelect).not.toHaveAttribute("aria-invalid", "true");
    expect(plantingInput).not.toHaveAttribute("aria-invalid", "true");
    expect(areaInput).not.toHaveAttribute("aria-invalid", "true");
    expect(submitButton).toBeEnabled();

    // Pressing Enter in an input behaves like clicking the primary button.
    fireEvent.submit(form!);
    expect(onSubmitSpy).not.toHaveBeenCalled();

    // All affected fields show their localized error at once.
    expect(cropSelect).toHaveAttribute("aria-invalid", "true");
    expect(bedSelect).toHaveAttribute("aria-invalid", "true");
    expect(plantingInput).toHaveAttribute("aria-invalid", "true");
    expect(areaInput).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Kultur ist ein Pflichtfeld")).toBeInTheDocument();
    expect(screen.getByText("Beet ist ein Pflichtfeld")).toBeInTheDocument();
    expect(screen.getByText("Gib einen gültigen Aussaattermin ein.")).toBeInTheDocument();
    expect(screen.getByText("Bitte gib einen gültigen Zahlenwert ein, z. B. 3,9")).toBeInTheDocument();

    // Informative helper texts stay visible alongside errors in normal (non-error) colour.
    const cropHint = screen.getByText("Kulturhinweis bleibt sichtbar");
    const seasonHint = screen.getByText("Innerhalb der Saison: 1.1.2026 – 31.12.2026");
    const areaHint = screen.getByText("Leer oder „max“ nutzt die gesamte verfügbare Restfläche.");
    expect(cropHint).not.toHaveClass("Mui-error");
    expect(seasonHint).not.toHaveClass("Mui-error");
    expect(areaHint).not.toHaveClass("Mui-error");

    // Focus moves to the first invalid field in visual order (crop).
    await waitFor(() => expect(cropSelect).toHaveFocus());

    // Fixing crop clears crop error immediately while remaining errors stay.
    await user.click(cropSelect);
    await user.click(screen.getByRole("option", { name: "Karotte" }));
    expect(cropSelect).not.toHaveAttribute("aria-invalid", "true");
    expect(bedSelect).toHaveAttribute("aria-invalid", "true");

    // Re-submitting moves focus to the next invalid field in visual order (bed).
    await user.click(submitButton);
    expect(onSubmitSpy).not.toHaveBeenCalled();
    await waitFor(() => expect(bedSelect).toHaveFocus());

    // Fixing bed, planting date, and area clears each error immediately and allows submit.
    await user.click(bedSelect);
    await user.click(screen.getByRole("option", { name: "Parzelle | Beet" }));
    expect(bedSelect).not.toHaveAttribute("aria-invalid", "true");

    fireEvent.change(plantingInput, { target: { value: "15.05.2026" } });
    expect(plantingInput).not.toHaveAttribute("aria-invalid", "true");

    fireEvent.change(areaInput, { target: { value: "2,5" } });
    expect(areaInput).not.toHaveAttribute("aria-invalid", "true");

    await user.click(submitButton);
    expect(onSubmitSpy).toHaveBeenCalledTimes(1);
  });

  it("disables submit and ignores form submit events while submitting (#2711)", () => {
    const onSubmit = vi.fn();
    renderDialog(initialForm, { submitting: true, onSubmit });

    const dialog = screen.getByRole("dialog");
    const form = dialog.querySelector("form")!;
    const submitButton = screen.getByRole("button", { name: "Hinzufügen" });
    expect(submitButton).toBeDisabled();
    fireEvent.submit(form);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("keeps the hidden native planting-date input adjacent to the planting-date form control", () => {
    renderDialog(initialForm);

    const plantingInput = screen.getByRole("textbox", { name: "Pflanztermin" });
    const formControl = plantingInput.closest(".MuiFormControl-root");
    expect(formControl).not.toBeNull();
    const nativePicker = formControl?.nextElementSibling;
    expect(nativePicker).toBeInstanceOf(HTMLInputElement);
    expect(nativePicker).toHaveAttribute("type", "date");

    fireEvent.change(nativePicker!, { target: { value: "2026-06-20" } });
    expect(plantingInput).toHaveValue("20.06.2026");
  });

  it("shows the saving spinner on a page translated by the browser (#2921)", () => {
    const { setSubmitting } = renderDialog();
    translatePage();

    setSubmitting(true);

    expect(screen.getByRole("progressbar")).toBeInTheDocument();
  });

  it("formats native picker dates and placeholders in the active UI language (#3073)", async () => {
    const { default: i18n } = await import("../i18n");
    await i18n.changeLanguage("nl");
    try {
      const { unmount } = renderDialog({ ...initialForm, sowing_date: "", planting_date: "" });
      const plantingInput = screen.getByRole("textbox", { name: "Plantdatum" });
      expect(plantingInput).toHaveAttribute("placeholder", "DD-MM-JJJJ");
      const nativePicker = plantingInput.closest(".MuiFormControl-root")!.nextElementSibling as HTMLInputElement;
      fireEvent.change(nativePicker, { target: { value: "2026-01-31" } });
      expect(plantingInput).toHaveValue("31-01-2026");
      unmount();

      await i18n.changeLanguage("fr");
      renderDialog({ ...initialForm, sowing_date: "", planting_date: "" });
      const frInput = screen.getByRole("textbox", { name: "Date de plantation" });
      expect(frInput).toHaveAttribute("placeholder", "JJ/MM/AAAA");
      const frPicker = frInput.closest(".MuiFormControl-root")!.nextElementSibling as HTMLInputElement;
      fireEvent.change(frPicker, { target: { value: "2026-01-31" } });
      expect(frInput).toHaveValue("31/01/2026");
    } finally {
      await i18n.changeLanguage("de");
    }
  });

  describe("preselected cultivation type (#3311)", () => {
    const emptyForm: MobileCreateFormState = { ...buildMobileCreateForm(), bed: "101" };
    const typeField = () => screen.getByRole("combobox", { name: "Anbauart" });
    const choose = async (user: ReturnType<typeof userEvent.setup>, field: string, option: string) => {
      await user.click(screen.getByRole("combobox", { name: field }));
      await user.click(screen.getByRole("option", { name: option }));
    };

    it("opens empty, without a type or a message about a propagation duration", () => {
      renderDialog(emptyForm);
      expect(typeField()).not.toHaveTextContent(/Vorkultur|Direktsaat/);
      expect(screen.queryByText(/keine Anzuchtdauer/)).not.toBeInTheDocument();
      expect(screen.getByRole("textbox", { name: "Aussaattermin" })).toBeDisabled();
    });

    it("shows no propagation message for a type picked before the crop", async () => {
      const user = userEvent.setup();
      renderDialog(emptyForm);
      await choose(user, "Anbauart", "Vorkultur");
      expect(screen.queryByText(/keine Anzuchtdauer/)).not.toBeInTheDocument();
    });

    it("does not mirror a planting date into the sowing date before the crop is chosen", async () => {
      const user = userEvent.setup();
      renderDialog(emptyForm);
      await user.type(screen.getByRole("textbox", { name: "Pflanztermin" }), "01.05.2026");
      expect(screen.getByRole("textbox", { name: "Aussaattermin" })).toHaveValue("");
    });

    it("keeps the typed date as the sowing date of a crop that is only sown directly", async () => {
      const user = userEvent.setup();
      renderDialog(emptyForm);
      await user.type(screen.getByRole("textbox", { name: "Pflanztermin" }), "01.05.2026");
      await choose(user, "Kultur (Sorte)", "Karotte");
      expect(typeField()).toHaveTextContent("Direktsaat");
      expect(screen.getByRole("textbox", { name: "Aussaattermin" })).toBeEnabled();
      expect(screen.getByRole("textbox", { name: "Aussaattermin" })).toHaveValue("01.05.2026");
    });

    it("selects the default a variety inherits", async () => {
      const user = userEvent.setup();
      renderDialog(emptyForm);
      await choose(user, "Kultur (Sorte)", "Möhre (Nantaise)");
      expect(typeField()).toHaveTextContent("Direktsaat");
    });

    it("replaces a preselected type with the next crop's default", async () => {
      const user = userEvent.setup();
      renderDialog(emptyForm);
      await choose(user, "Kultur (Sorte)", "Karotte");
      expect(typeField()).toHaveTextContent("Direktsaat");
      await choose(user, "Kultur (Sorte)", "Zwiebel");
      expect(typeField()).toHaveTextContent("Vorkultur");
    });

    it("keeps a picked type the next crop offers, and else selects its default", async () => {
      const user = userEvent.setup();
      renderDialog(emptyForm);
      await choose(user, "Kultur (Sorte)", "Zwiebel");
      await choose(user, "Anbauart", "Direktsaat · ohne Verfahren");
      await choose(user, "Kultur (Sorte)", "Karotte");
      expect(typeField()).toHaveTextContent("Direktsaat");
      await choose(user, "Kultur (Sorte)", "Zwiebel");
      expect(typeField()).toHaveTextContent("Direktsaat");
      await choose(user, "Kultur (Sorte)", "Tomate (Moneymaker)");
      expect(typeField()).toHaveTextContent("Vorkultur");
    });

    it("keeps picked bought-in plants until the crop is only sown directly", async () => {
      const user = userEvent.setup();
      renderDialog(emptyForm);
      await choose(user, "Anbauart", "Pflanzung mit gekauften Pflanzen");
      await choose(user, "Kultur (Sorte)", "Zwiebel");
      expect(typeField()).toHaveTextContent("Pfl. Zukauf");
      await choose(user, "Kultur (Sorte)", "Karotte");
      expect(typeField()).toHaveTextContent("Direktsaat");
    });

    it("leaves the stored type of a plan being edited when its crop changes", async () => {
      const user = userEvent.setup();
      renderDialog(initialForm, { isEdit: true });
      await choose(user, "Kultur (Sorte)", "Karotte");
      expect(typeField()).toHaveTextContent("Vorkultur");
    });
  });
});
