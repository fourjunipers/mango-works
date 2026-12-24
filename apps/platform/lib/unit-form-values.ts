import { fromKm } from "./distance";

/** What a vehicle's Details form shows, as text in its boxes. */
export type UnitFormValues = {
  id?: string;
  /** When the bike was last changed, as loaded: a save from an older form is checked against it. */
  updated_at?: string;
  model_choice: string;
  location_id: string;
  plate: string;
  plate_pending: boolean;
  frame_number: string;
  engine_number: string;
  colour: string;
  model_year: string;
  /** In the shop's distance unit. */
  odometer: string;
  notes: string;
};

/** The columns of a vehicle that Details shows. */
export const UNIT_FORM_COLUMNS =
  "id, updated_at, product_id, location_id, plate, plate_pending, frame_number, engine_number, colour, model_year, current_odometer_km, notes";

type UnitFormRow = {
  id: string;
  updated_at: string;
  product_id: string;
  location_id: string;
  plate: string | null;
  plate_pending: boolean;
  frame_number: string | null;
  engine_number: string | null;
  colour: string | null;
  model_year: number | null;
  current_odometer_km: number;
  notes: string | null;
};

/** A stored vehicle as its Details form shows it: the page and the save read it alike. */
export function unitFormValues(
  unit: UnitFormRow,
  distanceUnit: "km" | "mi",
): UnitFormValues & { id: string; updated_at: string } {
  return {
    id: unit.id,
    updated_at: unit.updated_at,
    model_choice: `model:${unit.product_id}`,
    location_id: unit.location_id,
    plate: unit.plate ?? "",
    plate_pending: unit.plate_pending,
    frame_number: unit.frame_number ?? "",
    engine_number: unit.engine_number ?? "",
    colour: unit.colour ?? "",
    model_year: unit.model_year ? String(unit.model_year) : "",
    odometer: String(fromKm(unit.current_odometer_km, distanceUnit)),
    notes: unit.notes ?? "",
  };
}

/**
 * Everything the form showed but the odometer, as one text that goes with a
 * save: the same text of the vehicle as it is now means that nobody else
 * changed anything a save would undo.
 */
export function shownDetails(values: UnitFormValues): string {
  return JSON.stringify([
    values.model_choice,
    values.location_id,
    values.plate,
    values.plate_pending,
    values.frame_number,
    values.engine_number,
    values.colour,
    values.model_year,
    values.notes,
  ]);
}
