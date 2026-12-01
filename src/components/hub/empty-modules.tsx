import { Lock } from "lucide-react";
import { Card } from "@/components/ui/card";

/** The Hub for someone who has not been given any module yet. */
export function EmptyModules() {
  return (
    <Card className="flex flex-col items-center gap-3 px-6 py-10 text-center">
      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-surface text-text-muted">
        <Lock className="h-5 w-5" aria-hidden="true" />
      </span>
      <h2 className="text-h3">You have no access to any module yet</h2>
      <p className="max-w-md text-sm text-text-muted">
        Ask your administrator to add you to a group or give you a module. Once they do, it appears here straight away.
      </p>
    </Card>
  );
}
