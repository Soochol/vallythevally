import { Fragment, useId } from "react";
import { useNavigate } from "react-router";
import { usePublicMode } from "../../api/serverMode";
import { useIsOperator } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { CallMark } from "../community/CallMark";
import { useUnseenCallIds } from "../community/chatCalls";
import { pathOfPage } from "../page-rail/pages";
import { type PhonePlace, type PhonePlaceId, placesOfTab } from "../phone-shell/places";
import type { PhoneScreenProps } from "../phone-shell/registry";
import { ERROR_REPORT_LABEL, ERROR_REPORT_STATE } from "../requests/composeState";
import { PhoneReleases } from "../whats-new/PhoneReleases";
import "./phone-me.css";
import { type PhoneMenuValue, usePhoneMenuValues } from "./usePhoneMenuValues";

const COMMUNITY_LABEL = "커뮤니티";

const MENU_GROUPS: readonly { readonly title?: string; readonly ids: readonly PhonePlaceId[] }[] = [
  { ids: ["journal", "backtest"] },
  { title: COMMUNITY_LABEL, ids: ["chat", "board", "requests"] },
  { ids: ["ops", "settings"] },
];

function MenuValue({ id, value }: { readonly id: string; readonly value: PhoneMenuValue | undefined }) {
  if (value === undefined) return null;
  return (
    <span id={id} className="phone-me-menu-value" data-direction={value.direction}>
      <span className="phone-me-menu-value-text">{value.text}</span>
      {value.tail !== undefined && <span className="phone-me-menu-value-tail"> {value.tail}</span>}
    </span>
  );
}

export function PhoneMeMenu({ scrollRef, onOpenPlace }: Pick<PhoneScreenProps, "scrollRef" | "onOpenPlace">) {
  const publicMode = usePublicMode();
  const operator = useIsOperator();
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  const called = useUnseenCallIds().length > 0;
  const navigate = useNavigate();
  const places = placesOfTab("me", publicMode, { operator, signedIn });
  const rowId = useId();
  const values = usePhoneMenuValues(signedIn && places.some((place) => place.id === "requests"));
  const shownIn = (ids: readonly PhonePlaceId[]): readonly PhonePlace[] => places.filter((place) => ids.includes(place.id));

  return (
    <div className="phone-shell-screen" data-testid="phone-me-screen" data-me-view="menu">
      <div ref={scrollRef} className="phone-shell-scroll">
        <nav aria-label="내 것" className="phone-me-menu">
          <PhoneReleases />
          {MENU_GROUPS.map(({ title, ids }) => ({ title, shown: shownIn(ids) }))
            .filter(({ shown }) => shown.length > 0)
            .map(({ title, shown }) => (
              <div key={shown[0]!.id} className="phone-me-menu-group" role="group" aria-label={title}>
                {title && <h2 className="phone-me-menu-title">{title}</h2>}
                {shown.map((place) => (
                  <Fragment key={place.id}>
                    <button
                      type="button"
                      className="phone-me-menu-row"
                      data-me-place={place.id}
                      aria-labelledby={`${rowId}-${place.id}-label`}
                      aria-describedby={values[place.id] && `${rowId}-${place.id}-value`}
                      onClick={() => onOpenPlace?.(place.id)}
                    >
                      <span id={`${rowId}-${place.id}-label`} className="phone-me-menu-label">
                        {place.label}
                        {place.id === "chat" && called && <CallMark />}
                      </span>
                      <MenuValue id={`${rowId}-${place.id}-value`} value={values[place.id]} />
                    </button>
                    {place.id === "requests" && (
                      <button
                        type="button"
                        className="phone-me-menu-row"
                        onClick={() => navigate(pathOfPage("requests"), { state: ERROR_REPORT_STATE })}
                      >
                        {ERROR_REPORT_LABEL}
                      </button>
                    )}
                  </Fragment>
                ))}
              </div>
            ))}
        </nav>
      </div>
    </div>
  );
}
