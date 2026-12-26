"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import {
  ActionForm,
  CheckboxInput,
  TextArea,
  TextInput,
  useFieldError,
  type FormAction,
} from "@/components/action-form";
import { describedBy, Field, inputClass } from "@/components/form";
import { generalTypes, type GeneralType } from "@/lib/general-products";
import { cn } from "@/lib/utils";
import {
  createGeneralProduct,
  saveGeneralProduct,
  setStockQuantity,
  setUnitLabel,
} from "./actions";

/**
 * Forms for general products (owner, 13 Nov 2026): the two-choice start of
 * "New product", the General form, an item for sale's quantity and a gear
 * unit's label. Rental gear's stock forms are in gear-stock.tsx. Native
 * inputs throughout; every control is 44 px tall.
 */

const choiceClass = (on: boolean) =>
  cn(
    "flex min-h-14 cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors has-focus-visible:ring-2 has-focus-visible:ring-ring",
    on ? "border-primary bg-primary/5" : "bg-card hover:bg-muted",
  );

/**
 * New product opens with two choices, Vehicle and General. Vehicle is the
 * form as it was; General asks for a type, a name and a description.
 */
export function NewProductChoice({
  vehicle,
  general,
}: {
  vehicle: ReactNode;
  general: ReactNode;
}) {
  const t = useTranslations("Products.choice");
  const [choice, setChoice] = useState<"vehicle" | "general">("vehicle");
  return (
    <div className="space-y-5">
      <fieldset>
        <legend className="mb-2 block text-sm font-medium">
          {t("legend")}
        </legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {(["vehicle", "general"] as const).map((value) => (
            <label key={value} className={choiceClass(choice === value)}>
              <input
                type="radio"
                name="product_choice"
                value={value}
                checked={choice === value}
                onChange={() => setChoice(value)}
                className="mt-0.5 size-5 accent-primary"
              />
              <span>
                <span className="block font-medium">{t(value)}</span>
                <span className="block text-sm text-muted-foreground">
                  {t(`${value}Help`)}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {choice === "vehicle" ? vehicle : general}
    </div>
  );
}

/**
 * A general product. Adding one: its type (Rental gear, Item for sale,
 * Service or extra), a name, a description, and a quantity per location for
 * gear and items for sale; a service has none. No licence class, minimum age,
 * buffers or deposit. Editing one: the type is fixed.
 */
export function GeneralForm({
  slug,
  locations,
  values,
}: {
  slug: string;
  /** The shop's locations, for the quantity fields (adding only). */
  locations: { id: string; name: string }[];
  /** Editing: the product as it is. */
  values?: {
    id: string;
    type: GeneralType;
    name: string;
    description: string;
    track: boolean;
    damageCover: boolean;
    asksWhereTo: boolean;
  };
}) {
  const t = useTranslations("Products.general");
  const [type, setType] = useState<GeneralType>(values?.type ?? "gear");
  return (
    <ActionForm
      action={values ? saveGeneralProduct : createGeneralProduct}
      hidden={{
        slug,
        ...(values ? { id: values.id, type: values.type } : {}),
      }}
      submitLabel={values ? undefined : t("save")}
      className="max-w-3xl"
    >
      {!values && <TypeChoice type={type} onChange={setType} />}
      <TextInput
        name="name"
        label={t("name")}
        help={values ? undefined : t("nameHelp")}
        placeholder={t("namePlaceholder")}
        required
        maxLength={120}
        defaultValue={values?.name}
      />
      <TextArea
        name="description"
        label={t("description")}
        maxLength={2000}
        defaultValue={values?.description}
      />
      {type === "gear" && (
        <CheckboxInput
          name="track_units"
          label={t("trackUnits")}
          help={t("trackUnitsHelp")}
          defaultChecked={values?.track}
        />
      )}
      {values && type === "service" && (
        <>
          <CheckboxInput
            name="damage_cover"
            label={t("damageCover")}
            help={t("damageCoverHelp")}
            defaultChecked={values.damageCover}
          />
          <CheckboxInput
            name="asks_where_to"
            label={t("asksWhereTo")}
            help={t("asksWhereToHelp")}
            defaultChecked={values.asksWhereTo}
          />
        </>
      )}
      {!values && type !== "service" && (
        <div className="grid gap-5 sm:grid-cols-2">
          {locations.map((location) => (
            <TextInput
              key={location.id}
              name={`quantity:${location.id}`}
              label={
                locations.length > 1
                  ? t("quantityAt", { location: location.name })
                  : t("quantity")
              }
              help={t("quantityHelp")}
              inputMode="numeric"
              maxLength={6}
              className="max-w-28"
            />
          ))}
        </div>
      )}
      {!values && type === "service" && (
        <p className="text-sm text-muted-foreground">{t("serviceNote")}</p>
      )}
      {!values && (
        <p className="text-sm text-muted-foreground">{t("pricesAfterSave")}</p>
      )}
    </ActionForm>
  );
}

/**
 * The type of a new general product. A component of its own so that it sits
 * inside the form and can read the form's error for "type".
 */
function TypeChoice({
  type,
  onChange,
}: {
  type: GeneralType;
  onChange: (type: GeneralType) => void;
}) {
  const t = useTranslations("Products.general");
  const tType = useTranslations("Products.type");
  const error = useFieldError("type");
  return (
    // The group of radios is what can be invalid (a radio's role does not
    // take aria-invalid): it is marked and names its error. The role is on
    // the fieldset itself, so its legend is announced once (stage 11).
    <fieldset
      role="radiogroup"
      aria-labelledby="type-legend"
      aria-invalid={error ? true : undefined}
      aria-describedby={describedBy("type", { error })}
    >
      <legend id="type-legend" className="mb-2 block text-sm font-medium">
        {t("typeLegend")}
      </legend>
      <div className="grid gap-2 sm:grid-cols-3">
        {generalTypes.map((value) => (
          <label key={value} className={choiceClass(type === value)}>
            <input
              type="radio"
              name="type"
              value={value}
              checked={type === value}
              onChange={() => onChange(value)}
              className="mt-0.5 size-5 accent-primary"
            />
            <span>
              <span className="block font-medium">{tType(value)}</span>
              <span className="block text-sm text-muted-foreground">
                {t(`typeHelp.${value}`)}
              </span>
            </span>
          </label>
        ))}
      </div>
      {error && (
        <p
          id="type-error"
          role="alert"
          className="mt-2 text-sm text-destructive"
        >
          {error}
        </p>
      )}
    </fieldset>
  );
}

// The Stock tab --------------------------------------------------------------------------

/** "How many", with its own id so several forms can share a page. */
function CountField({
  id,
  label,
  help,
  defaultValue,
}: {
  id: string;
  label: string;
  help?: string;
  defaultValue?: number;
}) {
  const error = useFieldError("quantity");
  return (
    <Field id={id} label={label} help={help} error={error}>
      <input
        id={id}
        name="quantity"
        inputMode="numeric"
        maxLength={6}
        required
        autoComplete="off"
        defaultValue={defaultValue}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, { help, error })}
        className={cn(inputClass, "max-w-28")}
      />
    </Field>
  );
}

type StockTarget = {
  slug: string;
  /** The product. */
  id: string;
  /** The location. */
  location: string;
};

const hiddenOf = (target: StockTarget) => ({
  slug: target.slug,
  id: target.id,
  location: target.location,
});

/** One small form of the Stock tab: a count, perhaps a field more, a button. */
function StockForm({
  target,
  action,
  name,
  label,
  help,
  defaultValue,
  submitLabel,
  hidden,
}: {
  target: StockTarget;
  action: FormAction;
  /** Makes the field's id unique on the page. */
  name: string;
  label: string;
  help?: string;
  defaultValue?: number;
  submitLabel: string;
  hidden?: Record<string, string>;
}) {
  return (
    <ActionForm
      action={action}
      hidden={{ ...hiddenOf(target), ...hidden }}
      submitLabel={submitLabel}
      className="space-y-3"
    >
      <CountField
        id={`${name}-${target.location}`}
        label={label}
        help={help}
        defaultValue={defaultValue}
      />
    </ActionForm>
  );
}

/** An item for sale's "Change quantity": owners and managers. */
export function QuantityForm({
  target,
  current,
}: {
  target: StockTarget;
  current: number;
}) {
  const t = useTranslations("Products.stockTab");
  return (
    <StockForm
      // A saved quantity redraws the field with it.
      key={current}
      target={target}
      action={setStockQuantity}
      name="quantity"
      label={t("quantity")}
      help={t("quantityHelpSale")}
      defaultValue={current}
      submitLabel={t("changeQuantity")}
      hidden={{ type: "sale_item" }}
    />
  );
}

// One unit of tracked gear ---------------------------------------------------------------

/** A unit's optional label. Owners and managers. */
export function UnitLabelForm({
  slug,
  unit,
  label,
}: {
  slug: string;
  unit: string;
  label: string;
}) {
  const t = useTranslations("Products.stockTab");
  return (
    <ActionForm
      action={setUnitLabel}
      hidden={{ slug, unit }}
      submitLabel={t("saveLabel")}
      quiet
      className="flex flex-wrap items-end space-y-0 gap-x-3 gap-y-2"
    >
      <LabelField id={`label-${unit}`} defaultValue={label} />
    </ActionForm>
  );
}

function LabelField({
  id,
  defaultValue,
}: {
  id: string;
  defaultValue: string;
}) {
  const t = useTranslations("Products.stockTab");
  const error = useFieldError("label");
  return (
    <Field id={id} label={t("label")} error={error}>
      <input
        id={id}
        name="label"
        maxLength={60}
        autoComplete="off"
        defaultValue={defaultValue}
        placeholder={t("labelPlaceholder")}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, { error })}
        className={cn(inputClass, "max-w-64")}
      />
    </Field>
  );
}
