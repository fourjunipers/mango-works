import {
  Banknote,
  Bike,
  Calculator,
  CalendarDays,
  ChartColumn,
  ClipboardList,
  Contact,
  FileText,
  LayoutDashboard,
  MapPin,
  Package,
  PlusCircle,
  Settings,
  UserCircle,
  Users,
  Wrench,
} from "lucide-react";
import type { AdminArea, StaffTab } from "@/lib/roles";

/** Serializable nav entry passed from the server layout to client links. */
export type NavItem = {
  href: string;
  label: string;
  key: StaffTab | AdminArea | "customers" | "reports" | "papers" | "me";
};

/** The icon for a nav entry. */
export function NavIcon({
  navKey,
  className,
}: {
  navKey: NavItem["key"];
  className?: string;
}) {
  const props = { "aria-hidden": true, className };
  switch (navKey) {
    case "dashboard":
      return <LayoutDashboard {...props} />;
    case "orders":
      return <ClipboardList {...props} />;
    case "new-order":
      return <PlusCircle {...props} />;
    case "price-check":
      return <Calculator {...props} />;
    case "calendar":
      return <CalendarDays {...props} />;
    case "customers":
      return <Contact {...props} />;
    case "cash":
      return <Banknote {...props} />;
    case "reports":
      return <ChartColumn {...props} />;
    case "papers":
      return <FileText {...props} />;
    case "maintenance":
      return <Wrench {...props} />;
    case "products":
      return <Package {...props} />;
    case "fleet":
      return <Bike {...props} />;
    case "locations":
      return <MapPin {...props} />;
    case "team":
      return <Users {...props} />;
    case "settings":
      return <Settings {...props} />;
    case "me":
      return <UserCircle {...props} />;
  }
}
