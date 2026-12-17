import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { MobilePlanFormDialog } from "../components/planting-plans/MobilePlanFormDialog";
import type { MobileCreateFormState } from "../pages/plantingPlansUtils";
import type { Crop } from "../api/types";
import {
  getPlanPropagationInfo,
  getPlanSowingSchedule,
  getPlantingDateFromSowingDate as resolvePlantingDateFromSowingDate,
} from "../pages/planSowingDate";
import { parseGermanDateText, toIsoDateString, formatDateAsGerman } from "../components/data-grid/dateEditCellUtils";
import { useHarvestOverlapCheck, useTimingWindowCheck } from "../components/planting-plans/rotation/useRotationQueries";

vi.mock("../components/planting-plans/rotation/useRotationQueries", async (importOriginal) => {
  const original = await importOriginal<typeof import("../components/planting-plans/rotation/useRotationQueries")>();
  return {
    ...original,
    useHarvestOverlapCheck: vi.fn(original.useHarvestOverlapCheck),
    useTimingWindowCheck: vi.fn(original.useTimingWindowCheck),
  };
});

const anzuchtCrop: Crop = { id: 1, name: "Tomate", cultivation_types: ["pre_cultivation"], propagation_duration_days: 20 };
const anzuchtCropWithoutDuration: Crop = { id: 2, name: "Mystery", cultivation_types: ["pre_cultivation"] };
const directCrop: Crop = { id: 3, name: "Karotte", cultivation_types: ["direct_sowing"] };
const crops: Crop[] = [anzuchtCrop, anzuchtCropWithoutDuration, directCrop];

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
  const plantingDateIso = toIsoDateString(parseGermanDateText(form.planting_date));
  if (!plantingDateIso) {
    return "";
  }
  const schedule = getPlanSowingSchedule({ ...form, planting_date: plantingDateIso }, findCrop(form));
  return formatDateAsGerman(schedule?.sowingDate ?? null);
};

const getPlantingDateFromSowingDate = (form: MobileCreateFormState): string => {
  const sowingDateIso = toIsoDateString(parseGermanDateText(form.sowing_date));
  if (!sowingDateIso) {
    return form.planting_date;
  }
  return formatDateAsGerman(resolvePlantingDateFromSowingDate(sowingDateIso, form, findCrop(form)));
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
    getPlantsPerSqm?: (cropId: string) => number | null;
    placementAreaSqm?: number | null;
    bedOptions?: { value: string | number; label: string; historicalSuffix?: string }[];
  } = {},
) {
  function Wrapper() {
    const [currentForm, setForm] = useState(form);
    return (
      <MobilePlanFormDialog
        open
        isEdit={false}
        form={currentForm}
        setForm={setForm}
        error=""
        cropOptions={[
          { value: "1", label: "Tomate (Moneymaker)" },
          { value: "2", label: "Mystery" },
          { value: "3", label: "Karotte" },
        ]}
        bedOptions={options.bedOptions ?? [{ value: "101", label: "Parzelle | Beet" }]}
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
        getPlantsPerSqm={options.getPlantsPerSqm ?? (() => null)}
        plantsFromRows={options.plantsFromRows}
        placementAreaSqm={options.placementAreaSqm}
        getSowingDateDisabledReason={getSowingDateDisabledReason}
        getSowingDateFromPlantingDate={getSowingDateFromPlantingDate}
        getPlantingDateFromSowingDate={getPlantingDateFromSowingDate}
        onLinkedFieldEdited={vi.fn()}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
      />
    );
  }

  return render(<Wrapper />);
}

describe("MobilePlanFormDialog", () => {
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
    renderDialog({ ...initialForm, area_m2: "4", plants_count: "48" }, { plantsFromRows: true, getPlantsPerSqm: () => 80 });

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

  it("keeps sowing and planting date identical for direct sowing", () => {
    renderDialog({ ...initialForm, crop: "3", cultivation_type: "direct_sowing" });

    const plantingField = screen.getByRole("textbox", { name: "Pflanztermin" });
    fireEvent.change(plantingField, { target: { value: "10.09.2026" } });

    expect(screen.getByRole("textbox", { name: "Aussaattermin" })).toHaveValue("10.09.2026");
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
});
