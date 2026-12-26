"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ActionForm, CheckboxInput, Panel, RadioList, TextArea, TextInput } from "@/components/action-form";
import { inputClass } from "@/components/form";
import { Button } from "@/components/ui/button";
import { filledIn, ruleField } from "@/lib/booking-rules";
import { CANCEL_TEXT_MOST, nobodyCanPay, payChoice, type OnlineBookingRead } from "@/lib/online-booking";
import { saveOnlineBookingAction } from "./actions";

/**
 * Settings › Online booking. The time between and the notice are always a
 * number: 24 filled in where nothing is stored, and said to count once saved.
 * What the customer pays when booking is a choice only where payments are set up.
 */
export function OnlineBookingForm({
  slug,
  address,
  open,
  settings,
}: {
  slug: string;
  address: string;
  /** False: booking pages aren't open on this site, and can't be switched on. */
  open: boolean;
  settings: OnlineBookingRead;
}) {
  const t = useTranslations("Settings.onlineBooking");
  const between = filledIn.timeBetween(settings.time_between_minutes);
  const many = settings.locations.length > 1;
  const [payNow, setPayNow] = useState<string>(payChoice(settings.pay).choice);
  const help = (text: string, suggested: boolean) => (suggested ? `${t("filledIn")} ${text}` : text);
  return (
    <ActionForm action={saveOnlineBookingAction} hidden={{ slug }} className="max-w-3xl">
      <Panel title={t("page.title")}>
        <div className="mt-4 space-y-5">
          {open ? (
            <CheckboxInput
              name="enabled"
              label={t("page.on")}
              help={t(payNow === "nothing" ? "page.onHelp" : "page.onHelpPaid")}
              defaultChecked={settings.enabled}
            />
          ) : (
            <p role="note" className="text-sm text-muted-foreground">
              {t("page.notOpen")}
            </p>
          )}
          <Address address={address} />
          <PayWhenBooking pay={settings.pay} choice={payNow} onChoice={setPayNow} />
        </div>
      </Panel>
      <Panel title={t("when.title")} intro={t("when.intro")}>
        <div className="mt-4 grid gap-5 sm:grid-cols-2">
          <TextInput
            name="buffer_after_hours"
            label={t("when.timeBetween")}
            help={help(t("when.timeBetweenHelp"), between.suggested)}
            required
            inputMode="decimal"
            maxLength={6}
            defaultValue={between.text}
          />
          {settings.locations.map((location) => {
            const notice = filledIn.notice(location.min_notice_hours);
            return (
              <TextInput
                key={location.id}
                name={ruleField.location(location.id, "min_notice_hours")}
                label={many ? t("when.noticeAt", { name: location.name }) : t("when.notice")}
                help={help(t("when.noticeHelp"), notice.suggested)}
                required
                inputMode="numeric"
                maxLength={3}
                defaultValue={notice.text}
              />
            );
          })}
        </div>
      </Panel>
      <Panel title={t("cancel.title")}>
        <div className="mt-4">
          <TextArea
            name="cancel_text"
            label={t("cancel.text")}
            help={t("cancel.help")}
            rows={3}
            maxLength={CANCEL_TEXT_MOST}
            defaultValue={settings.cancel_text ?? ""}
          />
        </div>
      </Panel>
    </ActionForm>
  );
}

function PayWhenBooking({
  pay,
  choice,
  onChoice,
}: {
  pay: OnlineBookingRead["pay"];
  choice: string;
  onChoice: (choice: string) => void;
}) {
  const t = useTranslations("Settings.onlineBooking.page");
  const start = payChoice(pay);
  const help = (text: string) => (pay.can_pay ? text : t("payNotSetUp"));
  return (
    <div
      onChange={({ target }) => {
        if (target instanceof HTMLInputElement && target.name === "pay_now") onChoice(target.value);
      }}
    >
      <p className="mb-2 text-sm font-medium">{t("payNow")}</p>
      {nobodyCanPay(pay) && (
        <p role="alert" className="mb-2 text-sm text-destructive">
          {t("payEnded")}
        </p>
      )}
      <RadioList
        name="pay_now"
        legend={t("payNow")}
        defaultValue={start.choice}
        options={[
          { value: "nothing", label: t("payNothing"), help: t("payNothingHelp") },
          { value: "share", label: t("payShare"), help: help(t("payShareHelp")), disabled: !pay.can_pay },
          { value: "all", label: t("payAll"), help: help(t("payAllHelp")), disabled: !pay.can_pay },
        ]}
      />
      {choice === "share" && (
        <div className="mt-3 max-w-40">
          <TextInput name="pay_percent" label={t("payPercent")} required inputMode="numeric" maxLength={2} defaultValue={start.percent} />
        </div>
      )}
    </div>
  );
}

function Address({ address }: { address: string }) {
  const t = useTranslations("Settings.onlineBooking");
  const box = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState<"yes" | "failed">();
  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied("yes");
    } catch {
      setCopied("failed");
      box.current?.select();
    }
  }
  return (
    <div>
      <label htmlFor="booking-page-address" className="text-sm font-medium">
        {t("page.address")}
      </label>
      <div className="mt-1 flex gap-2">
        <input
          ref={box}
          id="booking-page-address"
          readOnly
          value={address}
          onFocus={(event) => event.currentTarget.select()}
          className={`${inputClass} min-w-0 flex-1`}
        />
        <Button type="button" variant="outline" className="h-11" onClick={copy}>
          {t("page.copy")}
        </Button>
      </div>
      <p aria-live="polite" className="mt-1 text-sm text-muted-foreground">
        {copied === "yes" ? t("page.copied") : copied === "failed" ? t("page.copyFailed") : ""}
      </p>
    </div>
  );
}
