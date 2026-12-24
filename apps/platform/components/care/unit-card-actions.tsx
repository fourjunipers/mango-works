"use client";

import { CalendarCheck, ClipboardCheck, Gauge, ReceiptText, Wrench } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import {
  OdometerForm,
  RenewalForm,
  StatusForm,
} from "@/app/[tenant]/fleet/unit-forms";
import {
  addUnitCharge,
  readUnitChargeTarget,
} from "@/app/[tenant]/maintenance/charge-actions";
import { UnitChargeDialog } from "@/components/maintenance/unit-charge";
import { OrderSheet } from "@/components/order/sheet";
import { Button } from "@/components/ui/button";
import { SavedNote, useCardSaved } from "./card-saved";
import { JobButton, type JobShop } from "./job-form";

const large =
  "h-auto min-h-20 w-full flex-col gap-1.5 px-2 py-3 text-base whitespace-normal [&_svg]:size-6";

/** A large button that opens one of the vehicle page's forms in a sheet. */
function FormButton({
  label,
  icon,
  form,
}: {
  label: string;
  icon: ReactNode;
  form: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const card = useCardSaved();
  return (
    <>
      <Button
        type="button"
        variant="outline"
        className={large}
        onClick={() => {
          card?.opened();
          setOpen(true);
        }}
      >
        {icon}
        {label}
      </Button>
      <OrderSheet open={open} onClose={() => setOpen(false)} title={label}>
        {form(() => {
          setOpen(false);
          card?.saved("actions");
        })}
      </OrderSheet>
    </>
  );
}

/**
 * "Add a charge": the mechanic's sheet for an extra charge. Whether the
 * vehicle is out or came back is asked only once the sheet is open. "Saved"
 * is said in the sheet itself.
 */
function ChargeButton({ shop }: { shop: JobShop }) {
  const t = useTranslations("StaffCharges");
  const [open, setOpen] = useState<{ unitId: string } | null>(null);
  const card = useCardSaved();
  const { slug, unitId } = shop;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="h-11 w-full text-base"
        onClick={() => {
          card?.opened();
          setOpen({ unitId });
        }}
      >
        <ReceiptText aria-hidden />
        {t("add")}
      </Button>
      <UnitChargeDialog
        open={open}
        currency={shop.currency}
        timeZone={shop.zone}
        load={() => readUnitChargeTarget(slug, unitId)}
        save={(typed, handoverId) => addUnitCharge(slug, typed, handoverId)}
        onClose={() => setOpen(null)}
      />
    </>
  );
}

/**
 * The bike card's four large buttons, and under them "Add a charge" for a
 * role that may add one by the vehicle, while it is in the fleet (a charge for
 * one that was sold is added on its order). The forms are the vehicle page's
 * own. One that can't be saved on this vehicle now is not there: a vehicle
 * that has left the fleet still takes a job that was done.
 */
export function UnitCardActions({
  shop,
  odometer,
  status,
  showCost,
  inFleet,
  mayCharge,
  ticked,
  help,
}: {
  shop: JobShop;
  /** The reading in the shop's unit, as the form's box has it. */
  odometer: string;
  status: string;
  /** Whether this role enters what a renewal cost. */
  showCost: boolean;
  /** Not sold or retired. */
  inFleet: boolean;
  /** mayChargeByUnit() of this role. */
  mayCharge: boolean;
  /** The tasks a new job starts with ticked. */
  ticked: string[];
  /** What the form says about its ticks; "" is nothing. */
  help: string;
}) {
  const t = useTranslations("FleetDue.card");
  const { slug, unitId: id } = shop;
  return (
    <div className="space-y-2" data-testid="card-actions">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {inFleet && (
          <FormButton
            label={t("odometer")}
            icon={<Gauge aria-hidden />}
            form={(close) => (
              <OdometerForm
                slug={slug}
                id={id}
                odometer={odometer}
                distanceUnit={shop.unit}
                onOk={close}
              />
            )}
          />
        )}
        <JobButton
          use="log"
          shop={shop}
          primary
          icon={<ClipboardCheck aria-hidden />}
          className={large}
          ticked={{ tasks: ticked, help }}
        />
        {inFleet && (
          <FormButton
            label={t("renewal")}
            icon={<CalendarCheck aria-hidden />}
            form={(close) => (
              <RenewalForm
                slug={slug}
                id={id}
                currency={shop.currency}
                showCost={showCost}
                onOk={close}
              />
            )}
          />
        )}
        {(status === "active" || status === "maintenance") && (
          <FormButton
            label={t("status")}
            icon={<Wrench aria-hidden />}
            form={(close) => (
              <StatusForm
                slug={slug}
                id={id}
                status={status}
                canRetireOrSell={false}
                onOk={close}
              />
            )}
          />
        )}
      </div>
      {inFleet && mayCharge && <ChargeButton shop={shop} />}
      <SavedNote place="actions" />
    </div>
  );
}
