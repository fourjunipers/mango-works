"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ActionForm, CheckboxInput, Panel, TextArea, TextInput } from "@/components/action-form";
import { inputClass } from "@/components/form";
import { Button } from "@/components/ui/button";
import { filledIn, ruleField } from "@/lib/booking-rules";
import { CANCEL_TEXT_MOST, type OnlineBookingRead } from "@/lib/online-booking";
import { saveOnlineBookingAction } from "./actions";

/**
 * Settings › Online booking. The time between and the notice are always a
 * number: 24 filled in where nothing is stored, and said to count once saved.
 * What is paid now has one answer in this part, so it is a line and no choice.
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
  const help = (text: string, suggested: boolean) => (suggested ? `${t("filledIn")} ${text}` : text);
  return (
    <ActionForm action={saveOnlineBookingAction} hidden={{ slug }} className="max-w-3xl">
      <Panel title={t("page.title")}>
        <div className="mt-4 space-y-5">
          {open ? (
            <CheckboxInput
              name="enabled"
              label={t("page.on")}
              help={t("page.onHelp")}
              defaultChecked={settings.enabled}
            />
          ) : (
            <p role="note" className="text-sm text-muted-foreground">
              {t("page.notOpen")}
            </p>
          )}
          <Address address={address} />
          <div>
            <p className="text-sm font-medium">{t("page.payNow")}</p>
            <p className="mt-1 text-sm text-muted-foreground">{t("page.payNothing")}</p>
          </div>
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
