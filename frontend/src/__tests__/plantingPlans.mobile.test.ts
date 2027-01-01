import { describe, expect, it } from "vitest";
import {
  buildMobileCreateForm,
  cultivationForNewPlan,
  getVisibleMobileRows,
} from "../pages/plantingPlansUtils";
import type { Crop } from "../api/types";

const carrot: Crop = { id: 1, name: "Karotte", cultivation_type: "direct_sowing", cultivation_types: ["direct_sowing"] };
const onion: Crop = {
  id: 2, name: "Zwiebel", cultivation_type: "direct_sowing", cultivation_types: ["direct_sowing", "pre_cultivation"],
};
const tomato: Crop = { id: 3, name: "Tomate", cultivation_type: "pre_cultivation", cultivation_types: ["pre_cultivation"] };
const inheritingVariety: Crop = {
  id: 4, name: "Zwiebel", variety: "Stuttgarter", cultivation_type: "", cultivation_types: [],
  effective_values: { cultivation_type: "direct_sowing", cultivation_types: ["direct_sowing", "pre_cultivation"] },
};

describe("PlantingPlans mobile create helpers", () => {
  it("prefills selected bed but leaves area empty in the mobile create form", () => {
    const form = buildMobileCreateForm({ bedId: 12 });

    expect(form.bed).toBe("12");
    expect(form.area_m2).toBe("");
    expect(form.cultivation_type).toBe("");
  });

  it("starts a form opened from a crop with that crop's default type (#3311)", () => {
    expect(buildMobileCreateForm({ cropId: 1 }, carrot)).toMatchObject({ crop: "1", cultivation_type: "direct_sowing" });
  });

  it.each([
    ["the only type of a crop", carrot, "direct_sowing"],
    ["the stored default of a crop with both types", onion, "direct_sowing"],
    ["the only home-raised type, not the bought-in plants", tomato, "pre_cultivation"],
    ["the default a variety inherits from its Kultur", inheritingVariety, "direct_sowing"],
    ["no type without a crop", undefined, ""],
  ] as const)("preselects %s (#3311)", (_case, crop, expected) => {
    expect(cultivationForNewPlan(crop).cultivation_type).toBe(expected);
  });

  it("keeps a picked type the crop offers and drops one it does not (#3311)", () => {
    expect(cultivationForNewPlan(onion, "pre_cultivation"))
      .toEqual({ cultivation_type: "pre_cultivation", picked_cultivation_type: "pre_cultivation" });
    expect(cultivationForNewPlan(tomato, "direct_sowing"))
      .toEqual({ cultivation_type: "pre_cultivation", picked_cultivation_type: undefined });
  });

  it("keeps picked bought-in plants exactly with crops that can be transplanted (#3311)", () => {
    expect(cultivationForNewPlan(onion, "purchased_transplant").cultivation_type).toBe("purchased_transplant");
    expect(cultivationForNewPlan(carrot, "purchased_transplant"))
      .toEqual({ cultivation_type: "direct_sowing", picked_cultivation_type: undefined });
  });

  it("filters draft rows from mobile card rendering", () => {
    const rows = [
      { id: 1, isNew: false, crop: 1, bed: 1, planting_date: "2026-04-01" },
      { id: -1, isNew: true, crop: 0, bed: 0, planting_date: "" },
    ] as Array<{
      id: number;
      isNew: boolean;
      crop: number;
      bed: number;
      planting_date: string;
    }>;

    const visibleRows = getVisibleMobileRows(rows as never);

    expect(visibleRows).toHaveLength(1);
    expect(visibleRows[0].id).toBe(1);
  });
});
