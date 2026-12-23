"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import {
  ActionForm,
  CheckboxInput,
  RadioList,
  SelectInput,
  TextArea,
  TextInput,
} from "@/components/action-form";
import { parseDistance } from "@/lib/distance";
import { renewalKinds, unitStatuses, workStatuses } from "@/lib/fleet";
import { shownDetails, type UnitFormValues } from "@/lib/unit-form-values";
import {
  addDowntime,
  addRenewal,
  deleteRenewal,
  endDowntime,
  saveFinancials,
  saveUnit,
  setUnitStatus,
  updateOdometer,
} from "./actions";

type Option = { value: string; label: string };
/** The number a save would write, as the server reads the box. */
const typedReading = (data: FormData) =>
  String(parseDistance(String(data.get("odometer") ?? "")));

/**
 * The question when the record is not what the page showed: the reading of
 * now as the action answered it (askAboutReading()), and the number sent.
 */
function useChangedQuestion() {
  const t = useTranslations("Fleet.unit");
  return (now: Record<string, string | number>, sent: FormData) =>
    t("odometerChangedConfirm", {
      current: String(now.current),
      unit: String(now.unit),
      typed: typedReading(sent),
    });
}

/**
 * Whether the reading typed is lower than the one on record. Both are read
 * as the server reads them (parseDistance), so the question is asked about
 * the number that would be saved; text the server will refuse asks nothing.
 */
function isLowerReading(
  typed: FormDataEntryValue | null,
  current: string,
): boolean {
  const reading = parseDistance(String(typed ?? ""));
  const onRecord = parseDistance(current);
  return (
    typeof reading === "number" &&
    typeof onRecord === "number" &&
    reading < onRecord
  );
}

/**
 * A vehicle's details: owners and managers. Its product is one dropdown, A
 * to Z by name. The odometer sits here too (a lower reading asks to confirm); the
 * location is the last field. Status has its own control on the bike page.
 */
export function UnitForm({
  slug,
  values,
  models,
  locations,
  distanceUnit,
  addModelHref,
  upcomingBookings = 0,
}: {
  slug: string;
  values: UnitFormValues;
  models: Option[];
  locations: Option[];
  distanceUnit: string;
  addModelHref: string;
  /** Bookings that hold this vehicle from now on: they move with it. */
  upcomingBookings?: number;
}) {
  const t = useTranslations("Fleet.unit");
  const changedQuestion = useChangedQuestion();
  // Each box has its own stored value as its key: when that changes under an
  // open page (somebody else's save, a job), the box is drawn anew. So one
  // nobody touched never sends an old value back, and what was typed in the
  // others stays.
  return (
    <ActionForm
      action={saveUnit}
      hidden={{
        slug,
        ...(values.id
          ? {
              id: values.id,
              updated_at: values.updated_at ?? "",
              upcoming_bookings: String(upcomingBookings),
              // What the odometer box showed: an untouched box is not a reading.
              odometer_shown: values.odometer,
              // And the rest: a save from an older page goes on when only
              // the odometer moved since.
              details_shown: shownDetails(values),
            }
          : {}),
      }}
      steady
      askText={changedQuestion}
      confirmIf={(data) => {
        if (!values.id) return undefined;
        const questions: string[] = [];
        // Another product or place: its upcoming bookings move with it.
        const model = String(data.get("model_choice") ?? "");
        const place = String(data.get("location_id") ?? "");
        const destination = [
          model !== values.model_choice
            ? models.find((m) => m.value === model)?.label
            : undefined,
          place !== values.location_id
            ? locations.find((l) => l.value === place)?.label
            : undefined,
        ].filter((name): name is string => !!name);
        if (upcomingBookings > 0 && destination.length > 0)
          questions.push(
            t("moveBookingsConfirm", {
              count: upcomingBookings,
              destination: destination.join(", "),
            }),
          );
        if (isLowerReading(data.get("odometer"), values.odometer)) {
          questions.push(
            t("odometerLowerConfirm", {
              typed: typedReading(data),
              current: values.odometer,
              unit: distanceUnit,
            }),
          );
          // Sent only if the person says yes: a "no" sends nothing at all.
          // It is about the reading of `updated_at`: a later one asks again.
          data.set("confirm_lower", "1");
        }
        return questions.length > 0 ? questions.join("\n\n") : undefined;
      }}
    >
      <div className="grid gap-5 md:grid-cols-2">
        <div>
          <SelectInput
            key={`model_choice ${values.model_choice}`}
            name="model_choice"
            label={t("model")}
            help={t("modelHelp")}
            required
            defaultValue={values.model_choice}
            options={[{ value: "", label: "—" }, ...models]}
          />
          <Link
            href={addModelHref}
            className="mt-2 inline-flex min-h-11 items-center text-sm font-medium underline"
          >
            {t("makeOrModelMissing")}
          </Link>
        </div>
        <TextInput
          key={`model_year ${values.model_year}`}
          name="model_year"
          label={t("modelYear")}
          help={t("modelYearHelp")}
          inputMode="numeric"
          maxLength={4}
          defaultValue={values.model_year}
        />
        <TextInput
          key={`odometer ${values.odometer}`}
          name="odometer"
          label={t("odometer", { unit: distanceUnit })}
          help={values.id ? t("odometerHelp") : undefined}
          inputMode="decimal"
          required
          defaultValue={values.odometer}
        />
        <div className="space-y-2">
          <TextInput
            key={`plate ${values.plate}`}
            name="plate"
            label={t("plate")}
            maxLength={30}
            defaultValue={values.plate}
          />
          <CheckboxInput
            key={`plate_pending ${values.plate_pending}`}
            name="plate_pending"
            label={t("platePending")}
            defaultChecked={values.plate_pending}
          />
        </div>
        <TextInput
          key={`colour ${values.colour}`}
          name="colour"
          label={t("colour")}
          maxLength={40}
          defaultValue={values.colour}
        />
        <TextInput
          key={`frame_number ${values.frame_number}`}
          name="frame_number"
          label={t("frameNumber")}
          maxLength={40}
          defaultValue={values.frame_number}
        />
        <TextInput
          key={`engine_number ${values.engine_number}`}
          name="engine_number"
          label={t("engineNumber")}
          maxLength={40}
          defaultValue={values.engine_number}
        />
        <SelectInput
          key={`location_id ${values.location_id}`}
          name="location_id"
          label={t("location")}
          required
          defaultValue={values.location_id}
          options={locations}
        />
      </div>
      <TextArea
        key={`notes ${values.notes}`}
        name="notes"
        label={t("notes")}
        maxLength={2000}
        defaultValue={values.notes}
      />
    </ActionForm>
  );
}

/**
 * The odometer. A reading lower than the current one is allowed for anyone
 * who may update it, after a confirmation; every reading is kept in the
 * readings log and the audit log records the change.
 */
export function OdometerForm({
  slug,
  id,
  odometer,
  distanceUnit,
  onOk,
}: {
  slug: string;
  id: string;
  odometer: string;
  distanceUnit: string;
  /** After a save, e.g. to close the sheet it is in. */
  onOk?: () => void;
}) {
  const t = useTranslations("Fleet.unit");
  const changedQuestion = useChangedQuestion();
  return (
    <ActionForm
      action={updateOdometer}
      onOk={onOk}
      hidden={{ slug, id, odometer_shown: odometer }}
      steady
      askText={(now, sent) => {
        sent.set("confirm_about", String(now.current));
        return changedQuestion(now, sent);
      }}
      confirmIf={(data) => {
        if (!isLowerReading(data.get("odometer"), odometer)) return undefined;
        // Sent only if the person says yes: a "no" sends nothing at all.
        // With the reading the yes is about: at another one it asks again.
        data.set("confirm_lower", "1");
        data.set("confirm_about", odometer);
        return t("odometerLowerConfirm", {
          typed: typedReading(data),
          current: odometer,
          unit: distanceUnit,
        });
      }}
    >
      <TextInput
        // As in UnitForm: the box follows the reading on record.
        key={odometer}
        name="odometer"
        label={t("odometer", { unit: distanceUnit })}
        inputMode="decimal"
        required
        defaultValue={odometer}
        className="max-w-xs"
      />
    </ActionForm>
  );
}

/**
 * The bike's one status, each choice with a line saying whether the bike can
 * be rented. Staff and mechanics may pick only active or maintenance.
 */
export function StatusForm({
  slug,
  id,
  status,
  canRetireOrSell,
  onOk,
}: {
  slug: string;
  id: string;
  status: string;
  canRetireOrSell: boolean;
  /** After a save, e.g. to close the sheet it is in. */
  onOk?: () => void;
}) {
  const t = useTranslations("Fleet");
  // Staff and mechanics move a vehicle only between active and maintenance
  // (units_guard, 20261123000100): one that is sold or retired is out of
  // their hands, so none of its choices can be picked.
  const outOfReach =
    !canRetireOrSell && !(workStatuses as readonly string[]).includes(status);
  const allowed: readonly string[] = canRetireOrSell
    ? unitStatuses
    : outOfReach
      ? []
      : workStatuses;
  return (
    <ActionForm
      action={setUnitStatus}
      onOk={onOk}
      hidden={{ slug, id, was: status }}
      // Retiring or selling takes the vehicle out of the fleet: ask first,
      // saying what will happen.
      confirmIf={(data) => {
        const next = data.get("status");
        if (next === status) return undefined;
        if (next === "retired") return t("unit.retireConfirm");
        if (next === "sold") return t("unit.sellConfirm");
        return undefined;
      }}
    >
      <RadioList
        // Redrawn when a button elsewhere (Restore, Retire instead) changes
        // the status, so the choices show what is saved. The form around it
        // stays, with its "Saved" note.
        key={status}
        name="status"
        legend={t("unit.status")}
        defaultValue={status}
        options={unitStatuses
          // Someone who can't retire or sell still sees it when that's what
          // the bike is, and the choices they could pick otherwise.
          .filter(
            (s) =>
              allowed.includes(s) ||
              s === status ||
              (workStatuses as readonly string[]).includes(s),
          )
          .map((s) => ({
            value: s,
            label: t(`status.${s}`),
            help: t(`statusHelp.${s}`),
            disabled: !allowed.includes(s),
          }))}
      />
    </ActionForm>
  );
}

/**
 * One button that sets a vehicle's status: "Restore" on a retired vehicle
 * (back to active), "Retire instead" when deleting was refused.
 */
export function SetStatusButton({
  slug,
  id,
  was,
  status,
  label,
  confirm,
}: {
  slug: string;
  id: string;
  was: string;
  status: "active" | "retired";
  label: string;
  confirm?: string;
}) {
  return (
    <ActionForm
      action={setUnitStatus}
      hidden={{ slug, id, was, status, button: "1" }}
      submitLabel={label}
      confirm={confirm}
      className="space-y-1"
    />
  );
}

/**
 * Downtime from and until. The boxes step by the shop's time step
 * (Settings › Orders, plan §9.1), like every date-and-time picker.
 */
export function DowntimeForm({
  slug,
  id,
  stepMinutes,
}: {
  slug: string;
  id: string;
  stepMinutes: number;
}) {
  const t = useTranslations("Fleet.downtime");
  return (
    <ActionForm
      action={addDowntime}
      hidden={{ slug, id }}
      submitLabel={t("add")}
    >
      <div className="grid gap-5 sm:grid-cols-2">
        <TextInput
          name="from"
          label={t("from")}
          // Blank = now, decided when it is saved. A time filled in when the
          // page opened would be stale by then.
          help={t("fromHelp")}
          type="datetime-local"
          step={stepMinutes * 60}
        />
        <TextInput
          name="until"
          label={t("until")}
          help={t("untilHelp")}
          type="datetime-local"
          step={stepMinutes * 60}
        />
      </div>
      <TextInput name="note" label={t("note")} maxLength={500} />
    </ActionForm>
  );
}

export function EndDowntimeButton({
  slug,
  unit,
  block,
  label,
}: {
  slug: string;
  unit: string;
  block: string;
  label: string;
}) {
  return (
    <ActionForm
      action={endDowntime}
      hidden={{ slug, unit, block }}
      submitLabel={label}
      destructive
      className="space-y-1"
    />
  );
}

/** Add or renew a tax or insurance record. The cost field is for owners and managers. */
export function RenewalForm({
  slug,
  id,
  currency,
  showCost,
  onOk,
}: {
  slug: string;
  id: string;
  currency: string;
  showCost: boolean;
  /** After a save, e.g. to close the sheet it is in. */
  onOk?: () => void;
}) {
  const t = useTranslations("Fleet.renewals");
  return (
    <ActionForm
      action={addRenewal}
      onOk={onOk}
      hidden={{ slug, id }}
      submitLabel={t("add")}
    >
      <div className="grid gap-5 sm:grid-cols-2">
        <SelectInput
          name="kind"
          label={t("kindLabel")}
          options={renewalKinds.map((kind) => ({
            value: kind,
            label: t(`kind.${kind}`),
          }))}
        />
        <TextInput name="provider" label={t("provider")} maxLength={200} />
        <TextInput name="reference_no" label={t("reference")} maxLength={100} />
        {showCost && (
          <TextInput
            name="cost"
            label={t("cost", { currency })}
            inputMode="decimal"
          />
        )}
        <TextInput name="starts_at" label={t("start")} type="date" />
        <TextInput name="expires_at" label={t("expiry")} type="date" required />
      </div>
    </ActionForm>
  );
}

export function DeleteRenewalButton({
  slug,
  renewal,
  label,
  confirm,
}: {
  slug: string;
  renewal: string;
  label: string;
  confirm: string;
}) {
  return (
    <ActionForm
      action={deleteRenewal}
      hidden={{ slug, renewal }}
      submitLabel={label}
      confirm={confirm}
      destructive
      className="space-y-1"
    />
  );
}

export type MoneyValues = {
  purchase_date: string;
  purchase_price: string;
  purchased_from: string;
  sold_at: string;
  sale_price: string;
  sold_to: string;
};

/** Purchase and sale details: the one place they are viewed, edited and saved. */
export function FinancialsForm({
  slug,
  id,
  currency,
  values,
}: {
  slug: string;
  id: string;
  currency: string;
  values: MoneyValues;
}) {
  const t = useTranslations("Fleet.money");
  return (
    <ActionForm action={saveFinancials} hidden={{ slug, id }}>
      <div className="grid gap-5 md:grid-cols-3">
        <TextInput
          name="purchase_date"
          label={t("purchaseDate")}
          type="date"
          defaultValue={values.purchase_date}
        />
        <TextInput
          name="purchase_price"
          label={t("purchasePrice", { currency })}
          inputMode="decimal"
          defaultValue={values.purchase_price}
        />
        <TextInput
          name="purchased_from"
          label={t("purchasedFrom")}
          maxLength={200}
          defaultValue={values.purchased_from}
        />
        <TextInput
          name="sold_at"
          label={t("soldAt")}
          type="date"
          defaultValue={values.sold_at}
        />
        <TextInput
          name="sale_price"
          label={t("salePrice", { currency })}
          inputMode="decimal"
          defaultValue={values.sale_price}
        />
        <TextInput
          name="sold_to"
          label={t("soldTo")}
          maxLength={200}
          defaultValue={values.sold_to}
        />
      </div>
    </ActionForm>
  );
}
