import type { SVGProps } from "react";
import { useTranslation } from "react-i18next";
import { runtimeOpenUrl } from "@/lib/runtime/bridge";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { ExternalLink } from "lucide-react";

const GithubIcon = (props: SVGProps<SVGSVGElement>) => (
  <svg
    viewBox="0 0 24 24"
    width="16"
    height="16"
    stroke="currentColor"
    strokeWidth="2.5"
    fill="none"
    strokeLinecap="round"
    strokeLinejoin="round"
    {...props}
  >
    <path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.87a3.37 3.37 0 0 0-.94-2.61c3.14-.35 6.44-1.54 6.44-7A5.44 5.44 0 0 0 20 4.77 5.07 5.07 0 0 0 19.91 1S18.73.65 16 2.48a13.38 13.38 0 0 0-7 0C6.27.65 5.09 1 5.09 1A5.07 5.07 0 0 0 5 4.77a5.44 5.44 0 0 0-1.5 3.78c0 5.42 3.3 6.61 6.44 7A3.37 3.37 0 0 0 9 18.13V22" />
  </svg>
);


import { GITHUB_URL, GITHUB_REPO } from "@/lib/support/updateChecker";
const UPSTREAM = "https://github.com/senapati484/teledrive";

export default function AboutSection() {
  const { t } = useTranslation("settings");
  return (
    <section className="max-w-md mx-auto rounded-2xl border border-border bg-card p-5 space-y-5">
      <Button type="button" variant="outline" className="min-h-11 w-full rounded-xl gap-2" onClick={async()=>{try{await runtimeOpenUrl(GITHUB_URL);}catch{toast.error(t("about.toasts.openLinkFailed"));}}}><GithubIcon className="size-4 shrink-0"/><span>{GITHUB_REPO}</span><ExternalLink className="size-3.5 shrink-0"/></Button>
      <p className="text-sm leading-relaxed text-muted-foreground">{t("about.upstreamThanks")}</p>
      <Button type="button" variant="outline" className="min-h-11 w-full rounded-full gap-2" onClick={async () => {
        try { await runtimeOpenUrl(UPSTREAM); }
        catch { toast.error(t("about.toasts.openLinkFailed")); }
      }}>
        <GithubIcon className="size-4 shrink-0" />
        <span>senapati484/teledrive</span>
        <ExternalLink className="size-3.5 shrink-0" />
      </Button>
    </section>
  );
}
