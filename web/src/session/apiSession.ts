import { type ApiSessionHooks, installApiSession } from "../api/http";
import { useKiwoomStore } from "../stores/kiwoom";
import { isMockEnvironment } from "../stores/kiwoomLink";
import { accountFetch } from "./accountFetch";
import { DocumentAdapter, type SourceCheck } from "./documents";
import { reportSignedOut } from "./signedOut";

export function appApiSession(sourceCheck: SourceCheck): ApiSessionHooks {
  return {
    isMockEnvironment,
    signedOut: reportSignedOut,
    brokerStopped: (message) => useKiwoomStore.getState().reportStopped(message),
    brokerNotice: (message) => useKiwoomStore.getState().reportNotice(message),
    brokerAnswered: () => useKiwoomStore.getState().clearNotice(),
    documents: new DocumentAdapter(accountFetch, sourceCheck),
    accountFetch,
  };
}

export function installAppApiSession(sourceCheck: SourceCheck): void {
  installApiSession(appApiSession(sourceCheck));
}
