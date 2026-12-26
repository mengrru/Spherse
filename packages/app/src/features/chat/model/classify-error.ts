import { classifyChatErrorMessage } from "@spherse/rpc";
import type { ErrorEventCode } from "@spherse/contracts";

export function classifyErrorMessageString(message: string): ErrorEventCode {
  return classifyChatErrorMessage(message);
}
