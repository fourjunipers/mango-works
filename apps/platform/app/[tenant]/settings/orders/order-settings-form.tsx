"use client";

import { useTranslations } from "next-intl";
import {
  ActionForm,
  CheckboxInput,
  Panel,
  SelectInput,
  TextInput,
  useFieldError,
} from "@/components/action-form";
import { describedBy } from "@/components/form";
import { timeSteps } from "@/lib/order-view";
import {
  dayListText,
  leftoverOptions,
  orderField,
  staffPermissions,
  swapOptions,
  type OrderSettings,
  type StaffPermissions,
} from "@/lib/order-settings";
import { saveOrderSettingsAction, saveStaffPermissionsAction } from "./actions";

/** Words for this screen's own error keys ("Settings.orders.errors.*"). */
function useErrorText() {
  const t = useTranslations("Settings.orders");
  return (key: string) => {
    const known = key as "errors.saveFailed";
    return t.has(known) ? t(known) : undefined;
  };
}

/** A group of checkboxes with one error for the group (a list that must keep one). */
function CheckGroup({
  name,
  legend,
  help,
  children,
}: {
  name: string;
  legend: string;
  help?: string;
  children: React.ReactNode;
}) {
  const message = useFieldError(name);
  return (
    <fieldset
      aria-invalid={message ? true : undefined}
      aria-describedby={describedBy(name, { help, error: message })}
      className="space-y-1"
    >
      <legend className="text-sm font-medium">{legend}</legend>
      {help && (
        <p id={`${name}-help`} className="text-xs text-muted-foreground">
          {help}
        </p>
      )}
      <div className="grid gap-x-4 sm:grid-cols-2">{children}</div>
      {message && (
        <p
          id={`${name}-error`}
          role="alert"
          className="text-sm text-destructive"
        >
          {message}
        </p>
      )}
    </fieldset>
  );
}

/**
 * Settings › Orders, the order settings (Phase 3 stage 10): one Save for
 * all of them, through save_order_settings(), which saves everything sent
 * or nothing. The grace is on the Charge rules card (Settings › Pricing
 * and tax) from charge rules CR4. The swap and leftover choices live in the
 * pricing settings row, so a first save here makes it and fixes the shop's
 * currency: the form asks first (issue 164).
 */
export function OrderSettingsForm({
  slug,
  currency,
  firstSave,
  settings,
}: {
  slug: string;
  currency: string;
  /** No pricing settings row yet and the currency not yet fixed: ask before saving. */
  firstSave: boolean;
  settings: OrderSettings;
}) {
  const t = useTranslations("Settings.orders");
  const tPricing = useTranslations("Settings.pricing");
  const tSwap = useTranslations("OrderChanges.swap.options");
  const tLeftover = useTranslations("OrderChanges.leftover");
  const errorText = useErrorText();
  const stepLabel = (minutes: number) =>
    minutes === 60 ? t("step.hour") : t("step.minutes", { minutes });

  return (
    <ActionForm
      action={saveOrderSettingsAction}
      hidden={{ slug }}
      submitLabel={t("saveSettings")}
      confirmIf={() =>
        firstSave ? tPricing("firstSaveConfirm", { currency }) : undefined
      }
      errorText={errorText}
      className="space-y-5"
    >
      <Panel title={t("times.title")} intro={t("times.intro")}>
        <div className="mt-4 grid gap-5 sm:grid-cols-2">
          <SelectInput
            name="time_step_minutes"
            label={t("times.step")}
            help={t("times.stepHelp")}
            defaultValue={String(settings.time_step_minutes)}
            options={timeSteps.map((m) => ({
              value: String(m),
              label: stepLabel(m),
            }))}
          />
          {/* The grace is on Settings › Pricing and tax's Charge rules
              card (charge rules CR4); the Moto Mangos no-show wait, its own
              setting from CR2 (plan Q3), takes its place here. */}
          <TextInput
            name="no_show_wait_minutes"
            label={t("times.noShowWait")}
            help={t("times.noShowWaitHelp")}
            required
            inputMode="numeric"
            maxLength={4}
            defaultValue={String(settings.no_show_wait_minutes)}
          />
        </div>
      </Panel>

      <Panel title={t("alerts.title")} intro={t("alerts.intro")}>
        <div className="mt-4 grid gap-5 sm:grid-cols-2">
          <TextInput
            name="overdue_alert_days"
            label={t("alerts.staffDays")}
            help={t("alerts.staffDaysHelp")}
            inputMode="numeric"
            maxLength={60}
            placeholder="1, 3, 15, 30"
            defaultValue={dayListText(settings.overdue_alert_days)}
          />
          <TextInput
            name="overdue_customer_days"
            label={t("alerts.customerDays")}
            help={t("alerts.customerDaysHelp")}
            inputMode="numeric"
            maxLength={60}
            defaultValue={dayListText(settings.overdue_customer_days)}
          />
        </div>
        <div className="mt-4">
          <CheckboxInput
            name="end_of_rental_email"
            label={t("alerts.endOfRental")}
            help={t("alerts.endOfRentalHelp")}
            defaultChecked={settings.end_of_rental_email}
          />
        </div>
        <p className="mt-3 text-sm text-muted-foreground">
          {t("alerts.sendingOff")}
        </p>
      </Panel>

      <Panel title={t("archive.title")} intro={t("archive.intro")}>
        <div className="mt-4 max-w-xs">
          <TextInput
            name="archive_after_days"
            label={t("archive.days")}
            help={t("archive.daysHelp")}
            required
            inputMode="numeric"
            maxLength={3}
            defaultValue={String(settings.archive_after_days)}
          />
        </div>
      </Panel>

      <Panel title={t("swap.title")} intro={t("swap.intro")}>
        <div className="mt-4 space-y-5">
          <CheckGroup name="swap_options" legend={t("swap.options")}>
            {swapOptions.map((o) => (
              <CheckboxInput
                key={o}
                name={orderField.swapOption(o)}
                label={tSwap(o)}
                defaultChecked={settings.swap_options.includes(o)}
              />
            ))}
          </CheckGroup>
          <div className="grid gap-5 sm:grid-cols-2">
            <SelectInput
              name="swap_default"
              label={t("swap.default")}
              defaultValue={settings.swap_default}
              options={swapOptions.map((o) => ({ value: o, label: tSwap(o) }))}
            />
          </div>
          <CheckboxInput
            name="swap_keep_discount"
            label={t("swap.keepDiscount")}
            help={t("swap.keepDiscountHelp")}
            defaultChecked={settings.swap_keep_discount}
          />
          <CheckGroup
            name="leftover_options"
            legend={t("swap.leftover")}
            help={t("swap.leftoverHelp")}
          >
            {leftoverOptions.map((o) => (
              <CheckboxInput
                key={o}
                name={orderField.leftoverOption(o)}
                label={tLeftover(o)}
                defaultChecked={settings.leftover_options.includes(o)}
              />
            ))}
          </CheckGroup>
          <div className="grid gap-5 sm:grid-cols-2">
            <SelectInput
              name="leftover_default"
              label={t("swap.leftoverDefault")}
              defaultValue={settings.leftover_default}
              options={leftoverOptions.map((o) => ({
                value: o,
                label: tLeftover(o),
              }))}
            />
          </div>
        </div>
      </Panel>
    </ActionForm>
  );
}

/**
 * Settings › Orders, the six staff permissions (plan §3.10): what staff may
 * do beyond the everyday work. Owners and managers may always. Saved on
 * their own, through save_staff_permissions(); each change is audited.
 */
export function StaffPermissionsForm({
  slug,
  permissions,
}: {
  slug: string;
  permissions: StaffPermissions;
}) {
  const t = useTranslations("Settings.orders");
  const errorText = useErrorText();
  return (
    <ActionForm
      action={saveStaffPermissionsAction}
      hidden={{ slug }}
      submitLabel={t("savePermissions")}
      errorText={errorText}
    >
      <Panel title={t("permissions.title")} intro={t("permissions.intro")}>
        <div className="mt-3 space-y-2">
          {staffPermissions.map((p) => (
            <CheckboxInput
              key={p}
              name={p}
              label={t(`permissions.${p}`)}
              help={t(`permissions.${p}_help`)}
              defaultChecked={permissions[p]}
            />
          ))}
        </div>
      </Panel>
    </ActionForm>
  );
}
