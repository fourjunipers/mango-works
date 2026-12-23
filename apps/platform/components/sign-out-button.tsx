import { LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * A plain form post, so it works before JavaScript loads. `then="join"` signs
 * out this device only and goes back to the invitation (app/auth/signout).
 */
export function SignOutButton({
  label,
  className,
  then,
}: {
  label: string;
  className?: string;
  then?: "join";
}) {
  return (
    <form action="/auth/signout" method="post" className={className}>
      {then && <input type="hidden" name="then" value={then} />}
      <Button type="submit" variant="outline" className="h-10 w-full">
        <LogOut aria-hidden />
        {label}
      </Button>
    </form>
  );
}
