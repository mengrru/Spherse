import { useEffect, useRef, useState } from "react";
import { useI18n } from "@spherse/i18n/react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { Button } from "../ui/button";
import { extractCodeText } from "./markdown-code-text";

interface CodeBlockProps extends React.HTMLAttributes<HTMLPreElement> {
  children?: React.ReactNode;
}

export function CodeBlock({ children, className, ...props }: CodeBlockProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = () => {
    if (!navigator.clipboard) return;
    const text = extractCodeText(children);
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 2000);
    }).catch(() => {});
  };

  return (
    <div className="group/code relative">
      <pre data-md-code className={className} {...props}>
        {children}
      </pre>
      <Button
        variant="ghost"
        size="icon-sm"
        className="absolute top-2 end-2 text-muted-foreground opacity-100 transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:group-hover/code:opacity-100 [@media(hover:hover)]:group-hover/code:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto"
        onClick={handleCopy}
        title={t("markdown.copyCode")}
        aria-label={t("markdown.copyCode")}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
      </Button>
    </div>
  );
}
