import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { ArrowLeft, ArrowRight, Compass, X } from 'lucide-react';
import {
  ONBOARDING_SCOPE_LABELS,
  ONBOARDING_STEPS,
  markOnboardingSeen,
} from './onboardingStorage';
import type { OnboardingScope, OnboardingStep } from './onboardingStorage';
import './onboarding-guide.css';

export interface OnboardingGuideProps {
  open: boolean;
  scope: OnboardingScope;
  accountId?: string | null;
  onOpenChange: (open: boolean) => void;
  onNavigate?: (to: string) => void;
}

interface RectBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

const SPOTLIGHT_PAD = 6;
const CARD_GAP = 14;
const VIEWPORT_MARGIN = 16;
const DESKTOP_CARD_WIDTH = 400;
const MOBILE_BREAKPOINT = 640;

function findVisibleTarget(selector?: string): HTMLElement | null {
  if (!selector || typeof document === 'undefined') return null;
  const parts = selector
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const part of parts) {
    let el: HTMLElement | null = null;
    try {
      el = document.querySelector<HTMLElement>(part);
    } catch {
      continue;
    }
    if (!el) continue;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
      continue;
    }
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) continue;
    // Skip elements fully outside viewport vertically or horizontally
    if (
      r.bottom < 0 ||
      r.top > window.innerHeight ||
      r.right < 0 ||
      r.left > window.innerWidth
    ) {
      continue;
    }
    return el;
  }
  return null;
}

function measureSpotlight(el: HTMLElement): RectBox {
  const r = el.getBoundingClientRect();
  const left = Math.max(4, Math.round(r.left - SPOTLIGHT_PAD));
  const top = Math.max(4, Math.round(r.top - SPOTLIGHT_PAD));
  const right = Math.min(window.innerWidth - 4, Math.round(r.right + SPOTLIGHT_PAD));
  const bottom = Math.min(window.innerHeight - 4, Math.round(r.bottom + SPOTLIGHT_PAD));
  return {
    left,
    top,
    width: Math.max(16, right - left),
    height: Math.max(16, bottom - top),
  };
}

function computeDesktopCardPosition(
  spot: RectBox,
  cardW: number,
  cardH: number,
  vw: number,
  vh: number,
): { left: number; top: number } {
  const clampedW = Math.min(cardW, vw - VIEWPORT_MARGIN * 2);
  const clampX = (x: number) =>
    Math.max(VIEWPORT_MARGIN, Math.min(vw - clampedW - VIEWPORT_MARGIN, Math.round(x)));
  const clampY = (y: number) =>
    Math.max(VIEWPORT_MARGIN, Math.min(vh - cardH - VIEWPORT_MARGIN, Math.round(y)));

  const spaceBelow = vh - (spot.top + spot.height) - VIEWPORT_MARGIN;
  const spaceAbove = spot.top - VIEWPORT_MARGIN;
  const spaceRight = vw - (spot.left + spot.width) - VIEWPORT_MARGIN;
  const spaceLeft = spot.left - VIEWPORT_MARGIN;

  // Prefer right of sidebar-like tall left targets
  if (spot.height > 180 && spaceRight >= clampedW + CARD_GAP) {
    return {
      left: clampX(spot.left + spot.width + CARD_GAP),
      top: clampY(spot.top),
    };
  }
  if (spaceBelow >= cardH + CARD_GAP) {
    return {
      left: clampX(spot.left + spot.width / 2 - clampedW / 2),
      top: clampY(spot.top + spot.height + CARD_GAP),
    };
  }
  if (spaceAbove >= cardH + CARD_GAP) {
    return {
      left: clampX(spot.left + spot.width / 2 - clampedW / 2),
      top: clampY(spot.top - cardH - CARD_GAP),
    };
  }
  if (spaceRight >= clampedW + CARD_GAP) {
    return {
      left: clampX(spot.left + spot.width + CARD_GAP),
      top: clampY(spot.top + spot.height / 2 - cardH / 2),
    };
  }
  if (spaceLeft >= clampedW + CARD_GAP) {
    return {
      left: clampX(spot.left - clampedW - CARD_GAP),
      top: clampY(spot.top + spot.height / 2 - cardH / 2),
    };
  }

  return {
    left: clampX((vw - clampedW) / 2),
    top: clampY((vh - cardH) / 2),
  };
}

export function OnboardingGuide({
  open,
  scope,
  accountId,
  onOpenChange,
  onNavigate,
}: OnboardingGuideProps) {
  const maskId = useId();
  const steps = ONBOARDING_STEPS[scope];
  const [stepIndex, setStepIndex] = useState(0);
  const [spotlight, setSpotlight] = useState<RectBox | null>(null);
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1440,
    h: typeof window !== 'undefined' ? window.innerHeight : 900,
  }));
  const [cardHeight, setCardHeight] = useState(260);
  const popupRef = useRef<HTMLDivElement | null>(null);

  const clampedIndex = Math.min(stepIndex, Math.max(0, steps.length - 1));
  const step: OnboardingStep | undefined = steps[clampedIndex];
  const isFirst = clampedIndex === 0;
  const isLast = clampedIndex === steps.length - 1;
  const isMobile = viewport.w <= MOBILE_BREAKPOINT;

  useEffect(() => {
    if (open) {
      setStepIndex(0);
    }
  }, [open, scope]);

  const finishAndClose = useCallback(() => {
    markOnboardingSeen(scope, accountId);
    onOpenChange(false);
  }, [scope, accountId, onOpenChange]);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        markOnboardingSeen(scope, accountId);
      }
      onOpenChange(nextOpen);
    },
    [scope, accountId, onOpenChange],
  );

  // Measure target element spotlight rect and keep synced on resize/scroll
  useLayoutEffect(() => {
    if (!open || !step) {
      setSpotlight(null);
      return;
    }

    let rafId = 0;
    const sync = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
      const target = findVisibleTarget(step.targetSelector);
      setSpotlight(target ? measureSpotlight(target) : null);
      if (popupRef.current) {
        const h = Math.ceil(popupRef.current.getBoundingClientRect().height);
        if (h > 40) setCardHeight(h);
      }
    };

    const scheduleSync = () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(sync);
    };

    sync();
    window.addEventListener('resize', scheduleSync, { passive: true });
    window.addEventListener('scroll', scheduleSync, { passive: true, capture: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', scheduleSync);
      window.removeEventListener('scroll', scheduleSync, true);
    };
  }, [open, step, clampedIndex]);

  // Measure card height when step content changes
  useLayoutEffect(() => {
    if (!open || !popupRef.current) return;
    const h = Math.ceil(popupRef.current.getBoundingClientRect().height);
    if (h > 40) setCardHeight(h);
  }, [open, clampedIndex]);

  if (!step) return null;

  const isAnchoredDesktop = !isMobile && spotlight !== null;
  const anchoredPos = isAnchoredDesktop
    ? computeDesktopCardPosition(spotlight, DESKTOP_CARD_WIDTH, cardHeight, viewport.w, viewport.h)
    : null;

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        {spotlight ? (
          <Dialog.Backdrop
            className="guide-backdrop guide-backdrop--spotlight"
            onClick={finishAndClose}
          >
            <svg
              className="guide-scrim-svg"
              viewBox={`0 0 ${viewport.w} ${viewport.h}`}
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <defs>
                <mask id={maskId}>
                  <rect width={viewport.w} height={viewport.h} fill="#ffffff" />
                  <rect
                    x={spotlight.left}
                    y={spotlight.top}
                    width={spotlight.width}
                    height={spotlight.height}
                    rx={12}
                    ry={12}
                    fill="#000000"
                  />
                </mask>
              </defs>
              <rect
                width={viewport.w}
                height={viewport.h}
                className="guide-scrim-fill"
                mask={`url(#${maskId})`}
              />
              <rect
                x={spotlight.left}
                y={spotlight.top}
                width={spotlight.width}
                height={spotlight.height}
                rx={12}
                ry={12}
                className="guide-spotlight-ring"
              />
            </svg>
          </Dialog.Backdrop>
        ) : (
          <Dialog.Backdrop className="guide-backdrop" />
        )}

        <Dialog.Popup
          ref={popupRef}
          className={`guide-popup${isAnchoredDesktop ? ' guide-popup--anchored' : ''}`}
          style={
            anchoredPos
              ? { left: `${anchoredPos.left}px`, top: `${anchoredPos.top}px` }
              : undefined
          }
          aria-label={ONBOARDING_SCOPE_LABELS[scope]}
        >
          <div className="guide-head">
            <div className="guide-step-meta">
              <Compass size={16} className="guide-step-meta__icon" aria-hidden="true" />
              <span className="guide-step-meta__count num">
                Шаг {clampedIndex + 1} из {steps.length}
              </span>
            </div>
            <Dialog.Close
              className="icon-btn guide-close"
              aria-label="Закрыть гид"
              title="Закрыть гид"
            >
              <X size={18} aria-hidden="true" />
            </Dialog.Close>
          </div>

          <div
            className="guide-progress"
            role="progressbar"
            aria-label="Прогресс знакомства с интерфейсом"
            aria-valuemin={1}
            aria-valuemax={steps.length}
            aria-valuenow={clampedIndex + 1}
          >
            {steps.map((item, idx) => (
              <span
                key={item.id}
                className={`guide-progress__seg${idx <= clampedIndex ? ' guide-progress__seg--done' : ''}`}
                aria-hidden="true"
              />
            ))}
          </div>

          <Dialog.Title className="guide-title" aria-live="polite" aria-atomic="true">
            {step.title}
          </Dialog.Title>
          <Dialog.Description className="guide-desc" aria-live="polite" aria-atomic="true">
            {step.description}
          </Dialog.Description>

          {step.highlights && step.highlights.length > 0 ? (
            <ul className="guide-shortcuts" aria-label="Полезные клавиши">
              {step.highlights.map((item) => (
                <li key={item.label} className="guide-shortcut">
                  <span className="guide-shortcut__keys">
                    {item.keys.map((key, kIdx) => (
                      <Fragment key={key}>
                        {kIdx > 0 ? <span className="guide-shortcut__plus">+</span> : null}
                        <kbd className="guide-kbd">{key}</kbd>
                      </Fragment>
                    ))}
                  </span>
                  <span className="guide-shortcut__label">{item.label}</span>
                </li>
              ))}
            </ul>
          ) : null}

          {step.action && onNavigate ? (
            <div className="guide-inline-action">
              <a
                href={step.action.href}
                className="guide-inline-link"
                onClick={(event) => {
                  if (
                    event.defaultPrevented ||
                    event.button !== 0 ||
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.altKey
                  ) {
                    return;
                  }
                  event.preventDefault();
                  finishAndClose();
                  onNavigate(step.action!.href);
                }}
              >
                <span>{step.action.label}</span>
                <ArrowRight size={15} aria-hidden="true" />
              </a>
            </div>
          ) : null}

          <div className="guide-footer">
            {isFirst ? (
              <button
                type="button"
                className="btn btn--quiet guide-btn-skip"
                onClick={finishAndClose}
              >
                Пропустить
              </button>
            ) : (
              <button
                type="button"
                className="btn btn--secondary guide-btn-prev"
                onClick={() => setStepIndex((prev) => Math.max(0, prev - 1))}
              >
                <ArrowLeft size={16} aria-hidden="true" />
                <span>Назад</span>
              </button>
            )}

            <button
              type="button"
              className="btn guide-btn-next"
              onClick={() => {
                if (isLast) {
                  finishAndClose();
                } else {
                  setStepIndex((prev) => Math.min(steps.length - 1, prev + 1));
                }
              }}
            >
              <span>{isLast ? 'Начать работу' : 'Далее'}</span>
              {!isLast ? <ArrowRight size={16} aria-hidden="true" /> : null}
            </button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export default OnboardingGuide;
