import { CoachAiResearchModal } from "@/components/coach/CoachAiResearchModal";
import { aiResearchEnabled, type AiResearchEvent } from "@/lib/coach/aiResearchContext";
import { coachResearchOnlyEnabled, RESEARCH_RANKING_NOTICE } from "@/lib/coach/researchOnly";
import { researchSummaryForCards } from "@/lib/coach/researchEvidencePresentation";
import { coachTicketCardSummary } from "@/lib/coachTicketCardSummary";
import { createCoachWorkPhases, type CoachWorkPhases } from "@/lib/coach/coachWorkPhases";
import type { CoachRequestTiming } from "@/lib/coach/coachRequestDeadline";
/**
 * Greenfield AI Coach — thin chat + hard-terminal session.
 *
 * Replaces the ~8k-line delivery god-file. One send → one session → one latch.
 * Parlay builds use board scan with an absolute UI budget; Q&A uses streamChat.
 * Slip photos (max 3) go straight to the vision model for keep/change analysis.
 * After latch the composer is always unlocked.
 */

import Feather from "@expo/vector-icons/Feather";
import { Image } from "expo-image";
import * as ImageManipulator from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppHeader } from "@/components/AppHeader";
import { CoachPlayerStatus } from "@/components/coach/CoachPlayerStatus";
import { coachPlayerStatusIdentity } from "@/lib/coach/playerStatus";
import { CoachBuildProgress } from "@/components/coach/CoachBuildProgress";
import {
  PickCard,
  gameSideFromPick,
  gameTotalFromPick,
  parsePicks,
  type ParsedPick,
} from "@/components/PickCard";
import { FONT } from "@/components/ui";
import { useAuth } from "@clerk/expo";
import { useSubscriptionOptional } from "@/context/SubscriptionContext";
import { useColors } from "@/hooks/useColors";
import {
  COACH_PREMIUM_FEATURE_LABEL,
  redactPremiumPickFields,
  resolveCoachAskAccess,
  isFreeTwoLegCoachPreview,
  freeCoachCardPresentation,
} from "@/lib/coachPremiumGate";
import { buildChatContext, streamChat, type ChatContext, type PropPoolEntry } from "@/lib/api";
import { buildCoachParlay } from "@/lib/coach/buildParlay";
import { isOpenCoachParlayAsk, resolveBuildLegTarget } from "@/lib/coach/parseAsk";
import { COACH_QUICK_PROMPTS, COACH_WELCOME_TEXT, claimCoachQuickPrompt, shouldShowCoachQuickPrompts } from "@/lib/coach/quickPrompts";
import {
  buildLiveCoachRecommendations,
  wantsLiveCoachAsk,
} from "@/lib/liveCoach";
import {
  armCoachAbsoluteTerminal,
  beginCoachSession,
  coachSessionIsTerminal,
  coachSessionMayAcceptLatePicks,
  coachSessionShouldKeepBusy,
  coachShortfallNote,
  createCoachSession,
  latchCoachSession,
  resolveCoachOutcome,
  upgradeCoachSessionOutcome,
} from "@/lib/coach/session";
import { classifySportCategoryFromAsk } from "@/lib/coachReliabilityClassify";
import { reportCoachScanReliability } from "@/lib/coachReliabilityReporter";
import {
  clearPendingTicketPicks,
  drainPendingTicketPicks,
} from "@/lib/coach/pendingTicketPicks";
import {
  coachTerminalTicketIsComplete,
  resolveCoachTerminalPicks,
  shouldPublishCoachTicketPicks,
} from "@/lib/coachTicketHold";
import {
  isSlipPhotoVisionOnly,
  MAX_COACH_IMAGES,
  wantsImproveSlip,
} from "@/lib/coachPhotoUpload";
import { rememberParlayBuild } from "@/lib/parlayVarietyMemory";
import { dedupePicksByMarketLadder } from "@/lib/marketLadderKey";
import { takeCoachLaunch } from "@/lib/coachSilentLaunch";
import { sanitizeCoachUserNote } from "@/lib/sanitizeCoachUserNote";
import { reconcileCoachTerminalNote } from "@/lib/coachPropsOnlyFailReason";
import { propsOnlySportLabelFromAsk } from "@/lib/boardScanPropDelivery";
import { COACH_SIM_MIN_CONFIDENCE } from "@/lib/gameSimQualityGates";
import { DEFAULT_SPORTS } from "@/lib/sports";
import { useFocusEffect, useRouter } from "expo-router";
import { AUTO_FREE_COACH_ASK, freeCoachAskForStyle, shouldAutoBuildFreeCoachPreview, type FreeCoachStyle } from "@/lib/coachAutoFreePreview";

type Role = "user" | "assistant";

type CoachResponseKind = "nleg_ticket" | "recommendation" | "qa";

type CoachMessage = {
  retryAsk?: string;
  deliveryStatus?: string;
  researchOnly?: boolean;
  researchOnlyMode?: boolean;
  heldLines?: { spreads: string[]; totals: string[] };
  id: string;
  role: Role;
  text: string;
  picks?: ParsedPick[];
  building?: boolean;
  buildStatus?: string;
  /** Frozen wall time from this session’s start to delivery, shown on preview only. */
  buildDurationMs?: number;
  requestedLegs?: number;
  /**
   * Automatic N-leg builds use nleg_ticket — PickCard must not offer Add-to-slip.
   * Individual recommendation / Q&A may use recommendation when slip UI is on.
   */
  responseKind?: CoachResponseKind;
  /** Local preview URIs for photos the user attached to this bubble. */
  imageUris?: string[];
};

function uid(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export default function CoachScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { isSignedIn } = useAuth();
  const sub = useSubscriptionOptional();
  const coachPremiumUnlocked = !!sub?.hydrated && !!sub.coachPremiumUnlocked;
  /** Server-verified research tester only — never a client email / EXPO_PUBLIC flag. */
  const researchTesterUnlocked =
    !!sub?.hydrated && !!sub.researchTesterAccess;
  const showComposer = !!isSignedIn && coachPremiumUnlocked;
  const [messages, setMessages] = useState<CoachMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      text: COACH_WELCOME_TEXT,
    },
  ]);
  const [statusPick,setStatusPick] = useState<ParsedPick | null>(null);
  const [aiResearchEvent,setAiResearchEvent] = useState<AiResearchEvent | null>(null);
  useEffect(() => { if (!coachPremiumUnlocked || !isSignedIn) { setStatusPick(null); setAiResearchEvent(null); } }, [coachPremiumUnlocked,isSignedIn]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [expandedHeldLines, setExpandedHeldLines] = useState<string | null>(null);
  const [attachedImages, setAttachedImages] = useState<{ uri: string; dataUrl: string }[]>([]);
  const [pickingImage, setPickingImage] = useState(false);
  const listRef = useRef<FlatList<CoachMessage>>(null);
  const quickPromptClaimRef = useRef(false);
  const showQuickPrompts = shouldShowCoachQuickPrompts({
    showComposer, welcomeOnly: messages.length === 1 && messages[0]?.id === "welcome",
    draft, busy, attachmentCount: attachedImages.length, pickingImage,
  });
  const followLatestRef = useRef(true);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const sendGenRef = useRef(0);
  const pendingTicketPicksRef = useRef<ParsedPick[]>([]);
  /** Last slip photos sent — re-attached silently on "give me a better one". */
  const lastSlipImagesRef = useRef<string[]>([]);
  /** Mid-scan flush: 0-prop buffers mean props still pending (any sport). */
  const propsIncompleteForFlush = (_ask: string | null | undefined, picks: ParsedPick[]) =>
    !picks.some((p) => !!p.isProp);
  /** Ask text for the open session — terminal flush uses it for football prop-mix caps. */
  const sessionAskTextRef = useRef("");
  /** Shared greenfield request id for build + delivery-commit / cancel telemetry. */
  const reliabilityRequestIdRef = useRef<string | null>(null);
  const reliabilityStartedAtRef = useRef(0);
  const reliabilityWorkPhasesRef = useRef<CoachWorkPhases | null>(null);
  /** Last build timing/perf for delivery-commit reliability POST (observe-only). */
  const reliabilityPerfRef = useRef<{
    loadMs?: number | null;
    enrichmentMs?: number | null;
    scanMs?: number | null;
    finalizationMs?: number | null;
    totalMs?: number | null;
    propSimMs?: number | null;
    gameSimMs?: number | null;
    qualificationMs?: number | null;
    lastCompletedPhase?: string | null;
    timeoutReason?: string | null;
    requestedSport?: string | null;
    effectiveSports?: string[] | null;
    candidatesPoolBefore?: number | null;
    candidatesPoolAfter?: number | null;
    candidatesSelected?: number | null;
    deepSimRequested?: number | null;
    deepSimCompleted?: number | null;
    qualifiedCount?: number | null;
  } | null>(null);
  /** Pick count committed at last terminal latch — used for late budget upgrades. */
  const terminalShownPickCountRef = useRef(0);
  /** Active assistant bubble for the open session — used to flush held picks on stop. */
  const activeAssistantIdRef = useRef<string | null>(null);
  const sessionRef = useRef(createCoachSession());
  const abortRef = useRef<AbortController | null>(null);

  const unlockComposer = useCallback(() => {
    setBusy(false);
  }, []);

  /**
   * Open the photo library (up to 3). Downscale ≤1024px + JPEG 0.55 so cellular
   * uploads stay under the API body cap (see slip-photo cellular fix).
   */
  const pickImage = useCallback(async () => {
    if (busy || pickingImage) return;
    const remaining = MAX_COACH_IMAGES - attachedImages.length;
    if (remaining <= 0) return;
    try {
      setPickingImage(true);
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsMultipleSelection: true,
        selectionLimit: remaining,
        quality: 1,
      });
      if (result.canceled || !result.assets?.length) return;
      const picked = result.assets.slice(0, remaining);
      const processed: { uri: string; dataUrl: string }[] = [];
      for (const asset of picked) {
        if (!asset.uri) continue;
        const actions =
          asset.width && asset.width > 1024 ? [{ resize: { width: 1024 } }] : [];
        const out = await ImageManipulator.manipulateAsync(asset.uri, actions, {
          compress: 0.55,
          format: ImageManipulator.SaveFormat.JPEG,
          base64: true,
        });
        if (!out.base64) continue;
        processed.push({
          uri: out.uri,
          dataUrl: `data:image/jpeg;base64,${out.base64}`,
        });
      }
      if (processed.length) {
        setAttachedImages((prev) =>
          [...prev, ...processed].slice(0, MAX_COACH_IMAGES),
        );
      }
    } catch {
      /* leave existing attachments */
    } finally {
      setPickingImage(false);
    }
  }, [busy, pickingImage, attachedImages.length]);

  /**
   * Tap a Coach pick card → real stats sheet (prop game log / team matchup).
   * Fail-closed: no handler when we can't ground a sheet. Does not touch
   * build/selection — navigation only.
   */
  const statsHandlerFor = useCallback(
    (p: ParsedPick): (() => void) | undefined => {
      // Fail-closed: never navigate with identity / line / odds when locked.
      if (!coachPremiumUnlocked) {
        return () => sub?.openSoftPaywall(COACH_PREMIUM_FEATURE_LABEL);
      }
      if (p.isProp) {
        if (!p.player && !p.athleteId) return undefined;
        return () => {
          router.push({
            pathname: "/prop/[id]",
            params: {
              id: p.athleteId ?? p.player ?? "prop",
              player: p.player ?? "",
              marketKey: p.propMarketKey ?? "",
              marketLabel: p.market,
              line: p.propLine != null ? String(p.propLine) : "",
              side: p.propSide ?? "",
              odds: String(p.odds),
              game: p.game,
              sport: p.sport ?? "",
              athleteId: p.athleteId ?? "",
              headshot: p.headshot ?? "",
              startsAt: p.startsAt ?? "",
              teamAbbr: p.teamAbbr ?? "",
              pick: p.pick,
            },
          });
        };
      }
      if (!p.sport) return undefined;
      const total = gameTotalFromPick(p);
      if (total) {
        return () => {
          router.push({
            pathname: "/team-pick/[id]",
            params: {
              id: `${total.away}-${total.home}-total`,
              kind: "total",
              away: total.away,
              home: total.home,
              isHome: "0",
              sport: p.sport ?? "",
              market: p.market,
              line: total.line != null ? String(total.line) : "",
              odds: String(p.odds),
              game: p.game,
              startsAt: p.startsAt ?? "",
              pick: p.pick,
              totalSide: total.side,
            },
          });
        };
      }
      const side = gameSideFromPick(p);
      if (!side) return undefined;
      return () => {
        router.push({
          pathname: "/team-pick/[id]",
          params: {
            id: side.name,
            team: side.name,
            opp: side.opp,
            isHome: side.isHome ? "1" : "0",
            sport: p.sport ?? "",
            market: p.market,
            line: side.line != null ? String(side.line) : "",
            odds: String(p.odds),
            game: p.game,
            startsAt: p.startsAt ?? "",
            pick: p.pick,
          },
        });
      };
    },
    [router, coachPremiumUnlocked, sub],
  );

  const patchAssistant = useCallback((id: string, patch: Partial<CoachMessage>) => {
    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  }, []);

  const finishSession = useCallback(
    (
      assistantId: string,
      opts: {
        picks: ParsedPick[];
        text: string;
        requestedLegs: number;
        failed?: boolean;
        /** Thrown mid-build — not a user stop (observe-only terminalStatus=error). */
        exception?: boolean;
        /** Absolute flush while props still scoring — honest shortfall, not quality bar. */
        propsPending?: boolean;
        heldLines?: CoachMessage["heldLines"];
        deliveryStatus?: string;
        retryAsk?: string;
        researchOnlyMode?: boolean;
      },
    ) => {
      const endResponse = reliabilityWorkPhasesRef.current?.begin("responseMs");
      const picks = dedupePicksByMarketLadder(opts.picks);
      const outcome = resolveCoachOutcome({
        pickCount: picks.length,
        requestedLegs: opts.requestedLegs,
        failed: opts.failed,
      });
      latchCoachSession(sessionRef.current, outcome);
      terminalShownPickCountRef.current = picks.length;
      if (picks.length > 0 && outcome !== "failed" && !opts.researchOnlyMode) {
        rememberParlayBuild(picks);
      }
      // Prefer the build note when present — it carries prop-pool context.
      // Only synthesize a generic shortfall when the build returned no text.
      // Strip any leaked `[CODE: detail]` machine traces before the bubble paints.
      const shortfall =
        !opts.text.trim() && (outcome === "shortfall" || outcome === "empty")
          ? coachShortfallNote(opts.requestedLegs, picks.length, {
              propsPending: opts.propsPending,
            })
          : "";
      // Free users: store redacted picks in message state (not full identity).
      const storedPicks = coachPremiumUnlocked || isFreeTwoLegCoachPreview(opts.requestedLegs)
        ? picks
        : picks.map((p) => redactPremiumPickFields(p as never) as ParsedPick);
      const recordedShortfall = opts.researchOnlyMode
        ? opts.text.split("\n\n").find(paragraph => paragraph.startsWith("Why it came up short:"))
        : undefined;
      const storedText =
        !coachPremiumUnlocked && !isFreeTwoLegCoachPreview(opts.requestedLegs) && storedPicks.length > 0
          ? opts.researchOnlyMode
            ? `Research only. ${storedPicks.length} of ${opts.requestedLegs} requested legs ready. Sign in or subscribe to reveal the picks and evidence.`
              + (recordedShortfall ? `\n\n${recordedShortfall}` : "")
            : `${storedPicks.length} qualifying pick${storedPicks.length === 1 ? "" : "s"} ready. AI Grade, Confidence, and Edge are shown on each card — sign in or subscribe to reveal teams, players, lines, and odds.`
          : sanitizeCoachUserNote([shortfall, opts.researchOnlyMode ? researchSummaryForCards(opts.text, storedPicks) : opts.text].filter(Boolean).join("\n\n"));
      patchAssistant(assistantId, {
        building: false,
        buildStatus: undefined,
        picks: storedPicks,
        buildDurationMs:
          opts.requestedLegs >= 2 && sessionRef.current.startedAtMs > 0
            ? Math.max(0, Date.now() - sessionRef.current.startedAtMs)
            : undefined,
        text: storedText,
        deliveryStatus: opts.deliveryStatus,
        retryAsk: opts.retryAsk,
        heldLines: storedPicks.length && !coachPremiumUnlocked && !isFreeTwoLegCoachPreview(opts.requestedLegs)
          ? undefined : opts.heldLines,
        requestedLegs: opts.requestedLegs || undefined,
        // Automatic N-leg / multi-leg Coach builds never use the legacy slip CTA.
        responseKind:
          opts.requestedLegs >= 3 ? "nleg_ticket" : "recommendation",
      });
      endResponse?.();
      // Observe-only: success only after a complete qualified ticket is latched.
      // Cancel/stop never counts as fulfilled. Underfill/timeout stay on buildParlay.
      const relId = reliabilityRequestIdRef.current;
      if (relId && opts.requestedLegs >= 3 && !opts.researchOnlyMode) {
        const ask = sessionAskTextRef.current;
        const durationMs =
          reliabilityStartedAtRef.current > 0
            ? Date.now() - reliabilityStartedAtRef.current
            : null;
        const perf = reliabilityPerfRef.current;
        if (opts.failed) {
          reportCoachScanReliability({
            requestId: relId,
            sportCategory: classifySportCategoryFromAsk(ask),
            requestedLegCount: opts.requestedLegs,
            returnedLegCount: picks.length,
            durationMs,
            picks,
            // Stop → cancellation record; thrown build → exception/error.
            cancelled: !opts.exception,
            eventType: opts.exception ? "coach_exception" : undefined,
            failureReason: opts.exception ? "exception" : undefined,
            rootCause: opts.exception ? "build_exception" : "user_cancelled",
            deliveryCommitted: false,
            ...(perf ?? {}),
            ...reliabilityWorkPhasesRef.current?.snapshot(),
          });
        } else if (outcome === "shown" && picks.length >= opts.requestedLegs) {
          reportCoachScanReliability({
            requestId: relId,
            sportCategory: classifySportCategoryFromAsk(ask),
            requestedLegCount: opts.requestedLegs,
            returnedLegCount: picks.length,
            durationMs,
            picks,
            deliveryCommitted: true,
            ...(perf ?? {}),
            ...reliabilityWorkPhasesRef.current?.snapshot(),
          });
        }
      }
      unlockComposer();
    },
    [patchAssistant, unlockComposer, coachPremiumUnlocked],
  );

  const send = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      const images = attachedImages;
      if (!text && !images.length) return;

      // Busy + open session: treat as stop. Busy + already latched: ignore.
      // Holding cards mid-build means stop must flush the buffer or the ticket
      // stays blank forever (building spinner with zero cards).
      if (busy) {
        if (sessionRef.current.outcome === "open") {
          abortRef.current?.abort();
          const assistantId = activeAssistantIdRef.current;
          const legs = sessionRef.current.requestedLegs;
          const buffered = pendingTicketPicksRef.current;
          const picks = resolveCoachTerminalPicks({
            bufferedPicks: buffered,
            messagePicks: null,
            askText: sessionAskTextRef.current,
            requestedLegs: legs,
            propPhaseIncomplete: propsIncompleteForFlush(
              sessionAskTextRef.current,
              buffered,
            ),
          });
          pendingTicketPicksRef.current = [];
          if (assistantId) {
            finishSession(assistantId, {
              picks,
              text: picks.length
                ? "Stopped — showing every pick that had cleared."
                : "Stopped before the ticket finished.",
              requestedLegs: legs,
              researchOnlyMode: messagesRef.current.find(m => m.id === assistantId)?.researchOnlyMode,
              failed: true,
            });
          } else {
            latchCoachSession(sessionRef.current, "failed");
            unlockComposer();
          }
        }
        return;
      }

      if (!images.length && /\b(?:first|1st)[\s_-]+(?:baskets?|made\s+field\s+goal)\b/i.test(text)) {
        setMessages((prev) => [
          ...prev,
          { id: uid("u"), role: "user", text },
          {
            id: uid("a"),
            role: "assistant",
            text: "AI Coach does not build First Basket tickets yet. For NBA opening-basket history, open Game Simulator → NBA → Player Props → First Basket.",
          },
        ]);
        setDraft("");
        return;
      }

      // Resolve outgoing images: fresh attachments, or silent re-attach on
      // "give me a better one" so the model can re-read the same slip.
      let outgoingImageDataUrls: string[] | undefined;
      if (images.length) {
        outgoingImageDataUrls = images.map((im) => im.dataUrl);
        lastSlipImagesRef.current = outgoingImageDataUrls;
      } else if (wantsImproveSlip(text) && lastSlipImagesRef.current.length) {
        outgoingImageDataUrls = lastSlipImagesRef.current;
      }
      const hasOutgoingImages = !!outgoingImageDataUrls?.length;
      const previewUris = images.length ? images.map((im) => im.uri) : undefined;

      const sendGen = ++sendGenRef.current;
      reliabilityWorkPhasesRef.current = null;
      const liveAsk = wantsLiveCoachAsk(text);
      const requestedLegs = resolveBuildLegTarget(text);
      // Live Coach asks never enter pregame buildParlay — even when they look like N-pick counts.
      // 1–15-leg parlay builds stay open to everyone (identity blurred without a sub).
      const parlayBuild =
        !liveAsk && isOpenCoachParlayAsk(text) && !hasOutgoingImages;

      const researchOnlyMode = parlayBuild && coachResearchOnlyEnabled();

      // Non-parlay Q&A (and live/photo analysis) requires auth + active subscription.
      const askAccess = resolveCoachAskAccess({
        askText: text,
        isParlayBuild: parlayBuild,
        signedIn: !!isSignedIn,
        premiumUnlocked: coachPremiumUnlocked,
      });
      if (!askAccess.allowed && !hasOutgoingImages && !liveAsk) {
        const assistantId = uid("a");
        setMessages((prev) => [
          ...prev,
          { id: uid("u"), role: "user", text },
          {
            id: assistantId,
            role: "assistant",
            text: askAccess.message,
          },
        ]);
        setDraft("");
        if (askAccess.reason === "subscribe" || askAccess.reason === "sign_in") {
          sub?.openSoftPaywall(COACH_PREMIUM_FEATURE_LABEL);
        }
        return;
      }
      // Live / photo paths are also premium detailed answers when not a parlay build.
      if (!askAccess.allowed && (hasOutgoingImages || liveAsk)) {
        const assistantId = uid("a");
        setMessages((prev) => [
          ...prev,
          {
            id: uid("u"),
            role: "user",
            text: text || (hasOutgoingImages ? "Analyze this ticket" : ""),
            imageUris: previewUris,
          },
          {
            id: assistantId,
            role: "assistant",
            text: askAccess.message,
          },
        ]);
        setDraft("");
        setAttachedImages([]);
        sub?.openSoftPaywall(COACH_PREMIUM_FEATURE_LABEL);
        return;
      }

      sessionAskTextRef.current = text;
      beginCoachSession(sessionRef.current, {
        sendGen,
        requestedLegs: liveAsk ? requestedLegs || 3 : parlayBuild ? requestedLegs : 0,
      });
      abortRef.current?.abort();
      const abort = new AbortController();
      abortRef.current = abort;

      const userMsg: CoachMessage = {
        id: uid("u"),
        role: "user",
        text: text || (hasOutgoingImages ? "Analyze this ticket" : ""),
        imageUris: previewUris,
      };
      const assistantId = uid("a");
      activeAssistantIdRef.current = assistantId;
      const assistantMsg: CoachMessage = {
        id: assistantId,
        role: "assistant",
        text: "",
        researchOnly: researchOnlyMode || (parlayBuild && researchTesterUnlocked),
        researchOnlyMode,
        building: true,
        buildStatus: hasOutgoingImages
          ? "Reading your ticket photo…"
          : liveAsk
            ? "Scanning LIVE board…"
            : parlayBuild
              ? "Starting board scan…"
              : "Thinking…",
        requestedLegs: liveAsk || parlayBuild ? requestedLegs || undefined : undefined,
      };
      setMessages((prev) => [...prev, userMsg, assistantMsg]);
      setDraft("");
      setAttachedImages([]);
      pendingTicketPicksRef.current = [];
      terminalShownPickCountRef.current = 0;
      setBusy(true);

      const fireAbsoluteTerminal = () => {
        if (sendGenRef.current !== sendGen) return;
        if (coachSessionIsTerminal(sessionRef.current)) return;
        // Do NOT call finishSession/setMessages inside a setMessages updater —
        // React can drop the nested update, leaving building:true forever while
        // the composer unlocks (stuck "Scoring ticket… N legs" card).
        // Drain+clear so raw pending identity cannot linger after budget terminal.
        if (researchOnlyMode) {
          abort.abort();
          finishSession(assistantId, { picks: [], requestedLegs, researchOnlyMode: true,
            text: `Research only. ${RESEARCH_RANKING_NOTICE}\n\nWhy it came up short:\n- Time ran out while verifying evidence.` });
          return;
        }
        const buffered = drainPendingTicketPicks(pendingTicketPicksRef);
        const ask = sessionAskTextRef.current || text;
        const propsPending = propsIncompleteForFlush(ask, buffered);
        const picks = resolveCoachTerminalPicks({
          bufferedPicks: buffered,
          messagePicks: null,
          askText: ask,
          requestedLegs,
          propPhaseIncomplete: propsPending,
        });
        const fullTicket = coachTerminalTicketIsComplete({
          picks,
          requestedLegs,
        });
        // Stop remaining scan work either way — full buffer is success, not a
        // user-facing timeout (empty note; never paint budget-stop copy).
        abort.abort();
        finishSession(assistantId, {
          picks,
          text: fullTicket ? "" : `Scoring reached its time limit before the scan finished. Returned ${picks.length} of ${requestedLegs} requested picks that cleared all checks. No ungraded filler was added.`,
          requestedLegs,
          // Full N/N after revalidation is a completed ticket — do not mark
          // props-pending shortfall when every seat already cleared.
          propsPending: fullTicket ? false : propsPending,
        });
      };

      try {
        // ---- Slip photo vision path (max 3) — analyze keep/change or improve ----
        if (hasOutgoingImages) {
          armCoachAbsoluteTerminal(sessionRef.current, fireAbsoluteTerminal);
          const visionOnly = isSlipPhotoVisionOnly({
            hasImages: true,
            text,
          });
          const askText =
            text ||
            "Analyze this ticket — what should I keep and what should I change?";

          let streamContext: ChatContext;
          let propPool: import("@/lib/api").PropPoolEntry[] = [];
          if (visionOnly) {
            // Skip 30s+ odds fan-out so cellular opens /chat before connect-stall.
            streamContext = {
              selectedSports: [],
              currentSlip: [],
              realGames: [],
              realOdds: [],
              realProps: [],
            };
            patchAssistant(assistantId, {
              buildStatus: "Reading the slip — keep vs change…",
            });
          } else {
            patchAssistant(assistantId, { buildStatus: "Pulling live odds to improve…" });
            const built = await buildChatContext(
              DEFAULT_SPORTS.slice(0, 6),
              [],
              abort.signal,
              null,
              false,
              askText,
              null,
              0,
            );
            if (sendGenRef.current !== sendGen) return;
            streamContext = built.context;
            propPool = built.propPool ?? [];
          }

          patchAssistant(assistantId, { buildStatus: "Writing analysis…" });
          let streamed = "";
          await streamChat({
            messages: [{ role: "user", content: askText }],
            context: streamContext,
            signal: abort.signal,
            imageDataUrls: outgoingImageDataUrls,
            firstTokenMs: 90_000,
            onToken: (full) => {
              streamed = full;
              if (sendGenRef.current !== sendGen) return;
              patchAssistant(assistantId, {
                text: full,
                buildStatus: "Writing analysis…",
              });
            },
          });
          if (sendGenRef.current !== sendGen) return;
          if (!coachSessionShouldKeepBusy(sessionRef.current)) return;

          // Improve-from-photo may emit PICK lines; parse when odds were loaded.
          let picks: ParsedPick[] = [];
          if (!visionOnly && streamed.trim()) {
            picks = parsePicks(
              streamed,
              streamContext.realOdds ?? [],
              propPool,
              [],
            );
          }
          finishSession(assistantId, {
            picks,
            text: picks.length ? "" : streamed.trim(),
            requestedLegs: picks.length || 0,
          });
          return;
        }

        // ---- Live Coach (NBA/WNBA/NFL/NHL live mains) ----
        // Isolated from buildParlay / pregame Monte Carlo. Never lowers quality to fill.
        if (liveAsk) {
          armCoachAbsoluteTerminal(sessionRef.current, fireAbsoluteTerminal);
          patchAssistant(assistantId, { buildStatus: "Scanning LIVE board…" });
          const liveResult = await buildLiveCoachRecommendations({
            askText: text,
            signal: abort.signal,
            onStatus: (status) => {
              if (sendGenRef.current !== sendGen) return;
              patchAssistant(assistantId, { buildStatus: status });
            },
          });
          if (sendGenRef.current !== sendGen) return;
          if (!coachSessionShouldKeepBusy(sessionRef.current)) return;
          const liveLegs = liveResult.intent.count || requestedLegs || 3;
          finishSession(assistantId, {
            picks: liveResult.picks,
            text: sanitizeCoachUserNote(liveResult.note),
            requestedLegs: liveLegs,
          });
          return;
        }

        if (parlayBuild) {
          // Monotonic total-request deadline from beginCoachSession — load counts
          // against the same window. Do NOT reset the clock after prefetch.
          const reliabilityRequestId = `greenfield-${Date.now()}`;
          reliabilityRequestIdRef.current = reliabilityRequestId;
          reliabilityStartedAtRef.current = sessionRef.current.startedAtMs;
          reliabilityPerfRef.current = null;
          const priorUserTexts = messagesRef.current
            .filter((m) => m.role === "user")
            .map((m) => m.text)
            .filter(Boolean);
          const workPhases = createCoachWorkPhases();
          reliabilityWorkPhasesRef.current = workPhases;
          const liveTiming: { current?: CoachRequestTiming } = {};
          const result = await buildCoachParlay({
            requestedLegs,
            askText: text,
            priorUserTexts,
            signal: abort.signal,
            requestStartedAtMs: sessionRef.current.startedAtMs,
            workPhases,
            reliabilityRequestId,
            researchTesterUnlocked,
            onTimingState: timing => { liveTiming.current = timing; },
            onResolvedAsk: ask => {
              if (sendGenRef.current === sendGen && !coachSessionIsTerminal(sessionRef.current)) sessionAskTextRef.current = ask;
            },
            onStatus: (status) => {
              if (sendGenRef.current !== sendGen) return;
              patchAssistant(assistantId, { buildStatus: status });
            },
            onPartialPicks: (picks, deliveryStatus) => {
              if (sendGenRef.current !== sendGen) return;
              // Buffer raw picks for build/flush logic only — never leave identity in message state for free users.
              pendingTicketPicksRef.current = [...picks];
              if (shouldPublishCoachTicketPicks("building")) {
                const stored = coachPremiumUnlocked || isFreeTwoLegCoachPreview(requestedLegs)
                  ? [...picks]
                  : picks.map((p) => redactPremiumPickFields(p as never) as ParsedPick);
                patchAssistant(assistantId, { picks: stored });
              }
              // Early success before the absolute budget: N revalidated seats
              // already cleared — stop scanning and latch without budget copy.
              // Provisional football reserved-seat buffers stay below N after
              // finalize and must not count as complete.
              if (
                requestedLegs >= 3 &&
                picks.length >= requestedLegs &&
                !coachSessionIsTerminal(sessionRef.current)
              ) {
                const askEarly = sessionAskTextRef.current || text;
                const propsPendingEarly = propsIncompleteForFlush(askEarly, picks);
                const validated = resolveCoachTerminalPicks({
                  bufferedPicks: picks,
                  messagePicks: null,
                  askText: askEarly,
                  requestedLegs,
                  propPhaseIncomplete: propsPendingEarly,
                });
                if (
                  coachTerminalTicketIsComplete({
                    picks: validated,
                    requestedLegs,
                  })
                ) {
                  const timing = liveTiming.current;
                  if (timing) {
                    reliabilityPerfRef.current = {
                      loadMs: timing.loadMs,
                      enrichmentMs: timing.contextMs,
                      scanMs: timing.scanMs,
                      finalizationMs: timing.finalizationMs,
                      lastCompletedPhase: timing.lastCompletedPhase,
                    };
                  }
                  clearPendingTicketPicks(pendingTicketPicksRef);
                  abort.abort();
                  finishSession(assistantId, {
                    picks: validated,
                    text: "",
                    deliveryStatus,
                    requestedLegs,
                    propsPending: false,
                  });
                }
              }
            },
          });
          if (researchOnlyMode) {
            if (sendGenRef.current !== sendGen || !coachSessionShouldKeepBusy(sessionRef.current)) return;
            finishSession(assistantId, {
              picks: result.picks,
              text: result.note,
              deliveryStatus: result.deliveryStatus,
              retryAsk: result.timedOut ? text : undefined,
              requestedLegs,
              researchOnlyMode: true,
            });
            return;
          }
          // Stash observe-only timings for delivery-commit / cancel reports.
          if (result.timing || result.perf) {
            reliabilityPerfRef.current = {
              loadMs: result.timing?.loadMs,
              enrichmentMs: result.timing?.contextMs,
              scanMs: result.timing?.scanMs,
              finalizationMs: result.timing?.finalizationMs,
              totalMs: result.timing?.totalMs,
              lastCompletedPhase: result.timing?.lastCompletedPhase,
              timeoutReason: result.timing?.timeoutReason,
              propSimMs: result.perf?.propSimMs,
              gameSimMs: result.perf?.gameSimMs,
              qualificationMs: result.perf?.qualificationMs,
              requestedSport: result.perf?.requestedSport,
              effectiveSports: result.perf?.effectiveSports ?? undefined,
              candidatesPoolBefore: result.perf?.candidatesPoolBefore,
              candidatesPoolAfter: result.perf?.candidatesPoolAfter,
              candidatesSelected: result.perf?.candidatesSelected,
              deepSimRequested: result.perf?.deepSimRequested,
              deepSimCompleted: result.perf?.deepSimCompleted,
              qualifiedCount: result.perf?.qualifiedCount,
            };
          }
          // Stale session: sendGen advanced — do not commit or report fulfillment.
          if (sendGenRef.current !== sendGen) return;
          // Prefer the finished ticket; if it somehow lands empty, flush the
          // buffer so holding cards mid-build can never hang as a blank ticket.
          const ask = sessionAskTextRef.current || text;
          const buffered = pendingTicketPicksRef.current;
          const picks =
            result.picks.length > 0
              ? result.picks
              : resolveCoachTerminalPicks({
                  bufferedPicks: buffered,
                  messagePicks: null,
                  askText: ask,
                  requestedLegs,
                  // Empty result mid-flight: hold seats if buffer has no props yet.
                  propPhaseIncomplete: propsIncompleteForFlush(ask, buffered),
                });
          pendingTicketPicksRef.current = [];

          // Budget may have already latched empty/shortfall while the scan was
          // still finishing. Accept a better late ticket without re-busying.
          if (!coachSessionShouldKeepBusy(sessionRef.current)) {
            if (
              coachSessionMayAcceptLatePicks(sessionRef.current, {
                latePickCount: picks.length,
                shownPickCount: terminalShownPickCountRef.current,
              })
            ) {
              const outcome = resolveCoachOutcome({
                pickCount: picks.length,
                requestedLegs,
              });
              upgradeCoachSessionOutcome(sessionRef.current, outcome);
              terminalShownPickCountRef.current = picks.length;
              // Late full ticket is a delivery commit for the same requestId.
              if (
                outcome === "shown" &&
                requestedLegs >= 3 &&
                picks.length >= requestedLegs
              ) {
                const relId =
                  result.reliabilityRequestId || reliabilityRequestIdRef.current;
                if (relId) {
                  const stashed = reliabilityPerfRef.current;
                  reportCoachScanReliability({
                    requestId: relId,
                    sportCategory: classifySportCategoryFromAsk(ask),
                    requestedLegCount: requestedLegs,
                    returnedLegCount: picks.length,
                    durationMs:
                      reliabilityStartedAtRef.current > 0
                        ? Date.now() - reliabilityStartedAtRef.current
                        : null,
                    picks,
                    deliveryCommitted: true,
                    ...workPhases.snapshot(),
                    ...(stashed ?? {
                      loadMs: result.timing?.loadMs,
                      enrichmentMs: result.timing?.contextMs,
                      scanMs: result.timing?.scanMs,
                      finalizationMs: result.timing?.finalizationMs,
                      totalMs: result.timing?.totalMs,
                      lastCompletedPhase: result.timing?.lastCompletedPhase,
                      timeoutReason: result.timing?.timeoutReason,
                      propSimMs: result.perf?.propSimMs,
                      gameSimMs: result.perf?.gameSimMs,
                      qualificationMs: result.perf?.qualificationMs,
                      requestedSport: result.perf?.requestedSport,
                      effectiveSports: result.perf?.effectiveSports ?? undefined,
                      candidatesPoolBefore: result.perf?.candidatesPoolBefore,
                      candidatesPoolAfter: result.perf?.candidatesPoolAfter,
                      candidatesSelected: result.perf?.candidatesSelected,
                      deepSimRequested: result.perf?.deepSimRequested,
                      deepSimCompleted: result.perf?.deepSimCompleted,
                      qualifiedCount: result.perf?.qualifiedCount,
                    }),
                  });
                }
              }
              const storedLate = coachPremiumUnlocked || isFreeTwoLegCoachPreview(requestedLegs)
                ? picks
                : picks.map((p) => redactPremiumPickFields(p as never) as ParsedPick);
              const lateFull = coachTerminalTicketIsComplete({
                picks,
                requestedLegs,
              });
              patchAssistant(assistantId, {
                building: false,
                buildStatus: undefined,
                picks: storedLate,
                deliveryStatus: result.deliveryStatus,
                // A late upgrade gets its actual delivery time, not the earlier shortfall time.
                buildDurationMs:
                  requestedLegs >= 2 && picks.length > 0 && sessionRef.current.startedAtMs > 0
                    ? Math.max(0, Date.now() - sessionRef.current.startedAtMs)
                    : undefined,
                // Full late ticket: never keep timedOut budget-stop copy.
                // Clear empty-budget / shortfall copy once a complete ticket lands.
                text:
                  !coachPremiumUnlocked && !isFreeTwoLegCoachPreview(requestedLegs) && storedLate.length > 0
                    ? `${storedLate.length} qualifying pick${storedLate.length === 1 ? "" : "s"} ready. AI Grade, Confidence, and Edge are shown on each card — sign in or subscribe to reveal teams, players, lines, and odds.`
                    : lateFull
                      ? ""
                      : sanitizeCoachUserNote(result.note),
                requestedLegs: requestedLegs || undefined,
                retryAsk: result.timedOut && picks.length < requestedLegs ? text : undefined,
              });
              unlockComposer();
              return;
            }
            // Empty late finish: reconcile one terminal note (budget/partial → failDiag).
            // Do not append a second empty lead onto the latched bubble.
            if (
              picks.length === 0 &&
              result.failDiag &&
              (sessionRef.current.outcome === "empty" ||
                sessionRef.current.outcome === "shortfall" ||
                sessionRef.current.outcome === "failed")
            ) {
              const sportLabel = propsOnlySportLabelFromAsk(ask, {
                failDiagSports: result.failDiag.sports,
              });
              const reconciled = reconcileCoachTerminalNote({
                priorText: "",
                nextText: result.note,
                nextFailDiag: result.failDiag,
                sportLabel,
                confidenceFloor: COACH_SIM_MIN_CONFIDENCE,
              });
              if (reconciled.trim()) {
                patchAssistant(assistantId, {
                  building: false,
                  buildStatus: undefined,
                  text: sanitizeCoachUserNote(reconciled),
                  requestedLegs: requestedLegs || undefined,
                });
                unlockComposer();
              }
            }
            return;
          }

          finishSession(assistantId, {
            picks,
            // Full N/N after revalidation — never surface budget-stop copy.
            text: sanitizeCoachUserNote(result.note),
            heldLines: result.heldLines,
            deliveryStatus: result.deliveryStatus,
            retryAsk: result.timedOut && picks.length < requestedLegs ? text : undefined,
            requestedLegs,
          });
          return;
        }

        armCoachAbsoluteTerminal(sessionRef.current, fireAbsoluteTerminal);
        patchAssistant(assistantId, { buildStatus: "Pulling live odds…" });
        const built = await buildChatContext(
          DEFAULT_SPORTS.slice(0, 6),
          [],
          abort.signal,
          null,
          false,
          text,
          null,
          0,
        );
        if (sendGenRef.current !== sendGen) return;
        patchAssistant(assistantId, { buildStatus: "Writing answer…" });
        let streamed = "";
        await streamChat({
          messages: [{ role: "user", content: text }],
          context: built.context,
          signal: abort.signal,
          onToken: (full) => {
            streamed = full;
            if (sendGenRef.current !== sendGen) return;
            patchAssistant(assistantId, { text: full, buildStatus: "Writing answer…" });
          },
        });
        if (sendGenRef.current !== sendGen) return;
        if (!coachSessionShouldKeepBusy(sessionRef.current)) return;
        const picks = parsePicks(
          streamed,
          built.context.realOdds ?? [],
          built.propPool ?? [],
          built.gameMeta ?? [],
        );
        finishSession(assistantId, {
          picks,
          text: picks.length ? "" : streamed.trim(),
          requestedLegs: 0,
        });
      } catch (err) {
        if (sendGenRef.current !== sendGen) return;
        // Stop already flushed held picks via finishSession — do not blank them.
        if (abort.signal.aborted && sessionRef.current.outcome !== "open") return;
        if (researchOnlyMode) {
          finishSession(assistantId, { picks: [], requestedLegs, researchOnlyMode: true, failed: true,
            text: `Research only. ${RESEARCH_RANKING_NOTICE}\n\nWhy it came up short:\n- Research inputs could not be loaded.` });
          return;
        }
        const message =
          err instanceof Error && err.message
            ? err.message
            : "Something went wrong building that reply.";
        const ask = sessionAskTextRef.current || text;
        const buffered = pendingTicketPicksRef.current;
        const propsPending = propsIncompleteForFlush(ask, buffered);
        const picks = resolveCoachTerminalPicks({
          bufferedPicks: buffered,
          messagePicks: null,
          askText: ask,
          requestedLegs,
          propPhaseIncomplete: propsPending,
        });
        pendingTicketPicksRef.current = [];
        finishSession(assistantId, {
          picks,
          text: message,
          requestedLegs,
          failed: true,
          exception: !abort.signal.aborted,
          propsPending,
        });
      }
    },
    [
      attachedImages,
      busy,
      finishSession,
      patchAssistant,
      unlockComposer,
      coachPremiumUnlocked,
      researchTesterUnlocked,
    ],
  );

  const autoPreviewOnFocusRef = useRef(false);
  const autoPreviewStyleRef = useRef<FreeCoachStyle | undefined>(undefined);
  useFocusEffect(useCallback(() => {
    const launch = takeCoachLaunch();
    if (launch?.freshThread && !busy) {
      const welcome: CoachMessage = {
        id: "welcome", role: "assistant",
        text: COACH_WELCOME_TEXT,
      };
      messagesRef.current = [welcome];
      setMessages([welcome]);
      quickPromptClaimRef.current = false;
      autoPreviewOnFocusRef.current = false;
      autoPreviewStyleRef.current = launch.freePreviewStyle;
    }
    const id = setTimeout(() => {
      if (shouldAutoBuildFreeCoachPreview({
        subscriptionHydrated: !!sub?.hydrated,
        premiumUnlocked: coachPremiumUnlocked,
        messageCount: messagesRef.current.length,
        busy,
        alreadyStartedOnFocus: autoPreviewOnFocusRef.current,
        pendingLaunch: !!(draft.trim() || attachedImages.length),
      })) {
        autoPreviewOnFocusRef.current = true;
        const ask = autoPreviewStyleRef.current
          ? freeCoachAskForStyle(autoPreviewStyleRef.current)
          : AUTO_FREE_COACH_ASK;
        autoPreviewStyleRef.current = undefined;
        void send(ask);
      }
    }, 250);
    // Keep the once-per-thread latch through busy/subscription re-renders.
    // Only a new explicit Home launch resets it.
    return () => { clearTimeout(id); };
  }, [sub?.hydrated, coachPremiumUnlocked, busy, draft, attachedImages.length, send]));

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      clearPendingTicketPicks(pendingTicketPicksRef);
      if (sessionRef.current.outcome === "open") {
        latchCoachSession(sessionRef.current, "failed");
      }
    };
  }, []);

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <AppHeader bottomGap={0}>
        <View style={{ paddingHorizontal: 16, paddingBottom: 10, gap: 4 }}>
          <Text style={{ color: colors.foreground, fontFamily: FONT.display, fontSize: 28 }}>
            AI Coach
          </Text>
          <Text style={{ color: colors.mutedForeground, fontFamily: FONT.body, fontSize: 13 }}>
            Research-backed picks using posted odds. No guaranteed outcomes.
          </Text>
        </View>
      </AppHeader>

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={insets.top + 8}
      >
        <FlatList
          ref={listRef}
          data={messages}
          keyExtractor={(m) => m.id}
          contentContainerStyle={{ paddingBottom: 16, gap: 10, flexGrow: showQuickPrompts ? 1 : undefined }}
          keyboardShouldPersistTaps="handled"
          ListFooterComponentStyle={showQuickPrompts ? { marginTop: "auto" } : undefined}
          ListFooterComponent={showQuickPrompts ? (
            <View style={{ paddingHorizontal: 16, paddingTop: 12, alignItems: "flex-start", gap: 5 }}>
              <Text style={{ color: colors.mutedForeground, fontFamily: FONT.body, fontSize: 12, marginBottom: 2 }}>
                Tap a suggestion to ask Coach
              </Text>
              {COACH_QUICK_PROMPTS.map((prompt) => (
                <Pressable
                  key={prompt.id}
                  testID={`coach-quick-prompt-${prompt.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={prompt.label}
                  accessibilityHint={prompt.id === "game-matchup"
                    ? "Starts research on today's upcoming matchups."
                    : prompt.id === "longshot"
                      ? "Asks Coach to explain longshot odds and risks."
                      : "Immediately sends this request to Coach."}
                  onPress={() => {
                    // Claim synchronously: two rapid presses must not start a
                    // second request or turn into a stop action.
                    if (!claimCoachQuickPrompt(quickPromptClaimRef,
                      showQuickPrompts && messagesRef.current.length === 1 &&
                      messagesRef.current[0]?.id === "welcome")) return;
                    Keyboard.dismiss();
                    followLatestRef.current = true;
                    void send(prompt.ask);
                  }}
                  style={({ pressed }) => ({
                    alignSelf: "flex-start",
                    minHeight: 44,
                    justifyContent: "center",
                    borderRadius: 22,
                    borderWidth: 1.5,
                    borderColor: colors.primary,
                    backgroundColor: colors.background,
                    paddingHorizontal: 16,
                    paddingVertical: 8,
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <Text style={{ color: colors.foreground, fontFamily: FONT.bold, fontSize: 13 }}>
                    {prompt.label}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
            followLatestRef.current = contentSize.height - layoutMeasurement.height - contentOffset.y < 100;
          }}
          scrollEventThrottle={100}
          onContentSizeChange={() => {
            if (busy && followLatestRef.current) listRef.current?.scrollToEnd({ animated: true });
          }}
          renderItem={({ item }) => {
            if (item.role === "user") {
              return (
                <View style={{ paddingHorizontal: 16, alignItems: "flex-end", gap: 8 }}>
                  {item.imageUris?.length ? (
                    <View
                      style={{
                        flexDirection: "row",
                        flexWrap: "wrap",
                        gap: 8,
                        justifyContent: "flex-end",
                        maxWidth: "88%",
                      }}
                    >
                      {item.imageUris.map((uri, idx) => (
                        <Image
                          key={`${item.id}-img-${idx}`}
                          source={{ uri }}
                          style={{
                            width: 96,
                            height: 96,
                            borderRadius: 12,
                            borderWidth: 1,
                            borderColor: colors.border,
                          }}
                          contentFit="cover"
                        />
                      ))}
                    </View>
                  ) : null}
                  {item.text.trim() ? (
                    <View
                      style={{
                        maxWidth: "88%",
                        backgroundColor: colors.primary,
                        borderRadius: 16,
                        paddingHorizontal: 14,
                        paddingVertical: 10,
                      }}
                    >
                      <Text style={{ color: "#fff", fontFamily: FONT.medium, fontSize: 15 }}>
                        {item.text}
                      </Text>
                    </View>
                  ) : null}
                </View>
              );
            }
            return (
              <View style={{ gap: 8 }}>
                {item.building ? (
                  <CoachBuildProgress
                    requestedLegs={item.requestedLegs ?? 0}
                    status={item.buildStatus || "Working…"}
                  />
                ) : null}
                {item.requestedLegs && item.requestedLegs >= 3 && !item.building ? (
                  <View style={{ paddingHorizontal: 16 }}>
                    <View
                      style={{
                        alignSelf: "flex-start",
                        backgroundColor: "rgba(59,130,246,0.15)",
                        borderColor: colors.primary,
                        borderWidth: 1,
                        borderRadius: 999,
                        paddingHorizontal: 10,
                        paddingVertical: 4,
                      }}
                    >
                      <Text
                        style={{
                          color: colors.primary,
                          fontFamily: FONT.semibold,
                          fontSize: 12,
                        }}
                      >
                        {(item.picks?.length ?? 0) < item.requestedLegs
                          ? `${item.picks?.length ?? 0} of ${item.requestedLegs} legs${item.retryAsk ? ", timed out" : ""}`
                          : `${item.requestedLegs}-leg parlay`}
                      </Text>
                    </View>
                  </View>
                ) : null}
                {!item.researchOnlyMode && !item.building && (item.requestedLegs || item.responseKind === "nleg_ticket") &&
                  item.picks?.length && freeCoachCardPresentation(item.requestedLegs, coachPremiumUnlocked).revealPick ? (
                    <Text style={{ paddingHorizontal: 16, color: colors.text, fontSize: 13 }}>
                      {coachTicketCardSummary(item.picks)}
                    </Text>
                  ) : null}
                {item.picks?.map((pick, idx) => {
                  const displayPick = freeCoachCardPresentation(item.requestedLegs, coachPremiumUnlocked).revealPick
                    ? pick
                    : (redactPremiumPickFields(pick as never) as ParsedPick);
                  return (
                    <View key={`${item.id}-pick-${idx}`} style={{ paddingHorizontal: 12 }}>
                      <PickCard
                        pick={displayPick}
                        badge={item.researchOnly ? {
                          text: "Research only",
                          caption: item.researchOnlyMode ? RESEARCH_RANKING_NOTICE : undefined,
                          tone: "value",
                        } : undefined}
                        hideReadout={item.researchOnlyMode}
                        freeCoachPreview={isFreeTwoLegCoachPreview(item.requestedLegs)}
                        onPress={item.researchOnlyMode ? (coachPlayerStatusIdentity(pick) ? (coachPremiumUnlocked && isSignedIn ? () => setStatusPick(pick) : () => sub?.openSoftPaywall(COACH_PREMIUM_FEATURE_LABEL)) : undefined) : statsHandlerFor(pick)}
                        lockPickDetails={freeCoachCardPresentation(item.requestedLegs, coachPremiumUnlocked).showSubscribeToReveal}
                        allowSlipActions={!item.researchOnly && item.responseKind !== "nleg_ticket" && freeCoachCardPresentation(item.requestedLegs, coachPremiumUnlocked).allowSlipActions}
                      />
                      {aiResearchEnabled() && item.researchOnlyMode && coachPremiumUnlocked && isSignedIn && pick.aiResearchEvent &&
                        !item.picks?.slice(0,idx).some(p => p.aiResearchEvent?.eventId === pick.aiResearchEvent?.eventId && p.aiResearchEvent?.sport === pick.aiResearchEvent?.sport) ? (
                        <Pressable accessibilityRole="button" onPress={() => setAiResearchEvent(pick.aiResearchEvent!)} style={{alignSelf:"flex-start",padding:10}}>
                          <Text style={{color:colors.primary,fontFamily:FONT.semibold,fontSize:13}}>View AI research</Text>
                        </Pressable>
                      ) : null}
                    </View>
                  );
                })}
                {item.text.trim() || (item.picks && item.picks.length > 0) ? (
                  <View style={{ paddingHorizontal: 16 }}>
                    <Text
                      style={{
                        color: colors.foreground,
                        fontFamily: FONT.body,
                        fontSize: 15,
                        lineHeight: 22,
                      }}
                    >
                      {!item.researchOnlyMode && !coachPremiumUnlocked && !isFreeTwoLegCoachPreview(item.requestedLegs) && item.picks && item.picks.length > 0
                        ? `${item.picks.length} qualifying pick${item.picks.length === 1 ? "" : "s"} ready. AI Grade, Confidence, and Edge are shown on each card — sign in or subscribe to reveal teams, players, lines, and odds.`
                        : (item.picks?.length ?? 0) === 0 && item.buildDurationMs != null &&
                            item.text.startsWith("Stopped at time budget.")
                          ? item.text.trim().replace("Stopped at time budget.", `Stopped at time budget after ${(item.buildDurationMs / 1000).toFixed(1)}s.`)
                          : item.text.trim()}
                    </Text>
                    {freeCoachCardPresentation(item.requestedLegs, coachPremiumUnlocked).showSubscribeToReveal && item.picks && item.picks.length > 0 ? (
                      <Pressable
                        onPress={() => sub?.openSoftPaywall(COACH_PREMIUM_FEATURE_LABEL)}
                        accessibilityRole="button"
                        accessibilityLabel="Sign In / Subscribe to Reveal Picks"
                        style={({ pressed }) => ({
                          marginTop: 10,
                          alignSelf: "flex-start",
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 6,
                          paddingVertical: 10,
                          paddingHorizontal: 14,
                          borderRadius: 12,
                          backgroundColor: colors.primary,
                          opacity: pressed ? 0.88 : 1,
                        })}
                      >
                        <Feather name="unlock" size={14} color={colors.primaryForeground} />
                        <Text
                          style={{
                            color: colors.primaryForeground,
                            fontFamily: FONT.bold,
                            fontSize: 13,
                          }}
                        >
                          {isSignedIn
                            ? "Subscribe to Reveal Picks"
                            : "Sign In / Subscribe to Reveal Picks"}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}
                {item.deliveryStatus ? (
                  <Text style={{ marginHorizontal: 16, color: colors.mutedForeground, fontFamily: FONT.body }}>
                    {item.deliveryStatus}
                  </Text>
                ) : null}
                {item.retryAsk && showComposer && !busy && !attachedImages.length ? (
                  <Pressable accessibilityRole="button" onPress={() => void send(item.retryAsk ?? "")}>
                    <Text style={{ marginHorizontal: 16, paddingVertical: 8, color: colors.primary, fontFamily: FONT.medium }}>
                      Retry this ticket
                    </Text>
                  </Pressable>
                ) : null}
                {item.heldLines && (item.heldLines.spreads.length + item.heldLines.totals.length > 0) ? (
                  <View style={{ paddingHorizontal: 16 }}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityHint="Shows held picks for research only"
                      accessibilityState={{ expanded: expandedHeldLines === item.id }}
                      onPress={() => setExpandedHeldLines(expandedHeldLines === item.id ? null : item.id)}
                    >
                      <Text style={{ color: colors.primary, fontFamily: FONT.medium, paddingVertical: 8 }}>
                        {[
                          item.heldLines.spreads.length ? `${item.heldLines.spreads.length} games with spreads held` : "",
                          item.heldLines.totals.length ? `${item.heldLines.totals.length} games with totals held` : "",
                        ].filter(Boolean).join(" · ")}
                      </Text>
                    </Pressable>
                    {(item.picks?.length ?? 0) === 0 && expandedHeldLines !== item.id ? (
                      <Pressable accessibilityRole="button" onPress={() => setExpandedHeldLines(item.id)}>
                        <Text style={{ color: colors.primary, fontFamily: FONT.medium, paddingVertical: 8 }}>
                          Show held picks as research only
                        </Text>
                      </Pressable>
                    ) : null}
                    {expandedHeldLines === item.id ? (
                      <Text style={{ color: colors.mutedForeground, fontFamily: FONT.body }}>
                        {"Research only. Excluded from the ticket and combined odds.\n"}
                        {[...item.heldLines.spreads, ...item.heldLines.totals].map(line => `Research · ${line}`).join("\n")}
                      </Text>
                    ) : null}
                  </View>
                ) : null}
                {!item.building && item.buildDurationMs != null && Number.isFinite(item.buildDurationMs) &&
                  ((item.picks?.length ?? 0) > 0 || !item.text.startsWith("Stopped at time budget.")) ? (
                  <Text
                    accessibilityRole="text"
                    style={{ marginHorizontal: 16, marginTop: 6, color: colors.mutedForeground, fontFamily: FONT.medium, fontSize: 12 }}
                  >
                    {(item.picks?.length ?? 0) >= (item.requestedLegs ?? 0)
                      ? `Built in ${(item.buildDurationMs / 1000).toFixed(1)}s`
                      : `Returned ${item.picks?.length ?? 0}/${item.requestedLegs} picks in ${(item.buildDurationMs / 1000).toFixed(1)}s`}
                  </Text>
                ) : null}
                {!item.building && !coachPremiumUnlocked && isFreeTwoLegCoachPreview(item.requestedLegs) && (item.picks?.length ?? 0) === 2 ? (
                  <View style={{ marginHorizontal: 12, marginTop: 8, padding: 16, borderWidth: 1, borderColor: colors.border, borderRadius: 16, backgroundColor: colors.card, gap: 10 }}>
                    <Text style={{ color: colors.foreground, fontFamily: FONT.bold, fontSize: 16 }}>Want more than 2 picks?</Text>
                    <Text style={{ color: colors.mutedForeground, fontFamily: FONT.body, fontSize: 14, lineHeight: 20 }}>
                      {isSignedIn
                        ? "Your 2-leg Coach picks are free. Subscribe to unlock 3–15 legs, detailed AI breakdowns, and premium Coach features."
                        : "Enjoy 2 free Coach picks without signing in. Sign in and subscribe to unlock 3–15 legs, detailed AI breakdowns, and premium Coach features."}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={isSignedIn ? "Subscribe for more Coach picks" : "Sign in or subscribe for more Coach picks"}
                      onPress={() => sub?.openSoftPaywall(COACH_PREMIUM_FEATURE_LABEL)}
                      style={({ pressed }) => ({ backgroundColor: colors.primary, borderRadius: 12, paddingVertical: 12, alignItems: "center", opacity: pressed ? 0.85 : 1 })}
                    >
                      <Text style={{ color: colors.primaryForeground, fontFamily: FONT.bold, fontSize: 14 }}>
                        {isSignedIn ? "Subscribe for More Picks" : "Sign In / Subscribe for More Picks"}
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            );
          }}
        />

        {showComposer ? (
        <>
        {/* Attached-photo previews — up to 3, above the composer until sent. */}
        {attachedImages.length ? (
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              gap: 12,
              paddingHorizontal: 12,
              paddingTop: 8,
            }}
          >
            {attachedImages.map((img, idx) => (
              <View key={`${img.uri}-${idx}`} style={{ alignSelf: "flex-start" }}>
                <Image
                  source={{ uri: img.uri }}
                  style={{
                    width: 84,
                    height: 84,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: colors.border,
                  }}
                  contentFit="cover"
                />
                <Pressable
                  onPress={() =>
                    setAttachedImages((prev) => prev.filter((_, i) => i !== idx))
                  }
                  hitSlop={8}
                  accessibilityLabel="Remove photo"
                  style={{
                    position: "absolute",
                    top: -8,
                    right: -8,
                    width: 24,
                    height: 24,
                    borderRadius: 12,
                    backgroundColor: colors.foreground,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Feather name="x" size={14} color={colors.background} />
                </Pressable>
              </View>
            ))}
          </View>
        ) : null}

        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingHorizontal: 12,
            paddingTop: 8,
            paddingBottom: Math.max(insets.bottom, 10),
            borderTopWidth: 1,
            borderTopColor: colors.border,
            backgroundColor: colors.background,
          }}
        >
          <Pressable
            onPress={() => void pickImage()}
            disabled={busy || pickingImage || attachedImages.length >= MAX_COACH_IMAGES}
            accessibilityLabel="Upload ticket photo"
            style={({ pressed }) => ({
              width: 42,
              height: 42,
              borderRadius: 21,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: colors.card,
              borderWidth: 1,
              borderColor: colors.border,
              opacity:
                pressed || busy || attachedImages.length >= MAX_COACH_IMAGES ? 0.6 : 1,
            })}
          >
            {pickingImage ? (
              <ActivityIndicator color={colors.mutedForeground} size="small" />
            ) : (
              <Feather name="image" size={20} color={colors.mutedForeground} />
            )}
          </Pressable>
          <TextInput
            value={draft}
            onChangeText={setDraft}
            placeholder="Ask for a parlay, player props, matchup…"
            placeholderTextColor={colors.mutedForeground}
            editable={!busy}
            multiline
            style={{
              flex: 1,
              minHeight: 42,
              maxHeight: 120,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.card,
              borderRadius: 22,
              paddingHorizontal: 14,
              paddingVertical: 10,
              color: colors.foreground,
              fontFamily: FONT.body,
              fontSize: 15,
            }}
            onSubmitEditing={() => void send(draft)}
          />
          <Pressable
            onPress={() => void send(draft)}
            disabled={(!draft.trim() && !attachedImages.length && !busy) || pickingImage}
            style={({ pressed }) => ({
              width: 42,
              height: 42,
              borderRadius: 21,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor:
                busy || draft.trim() || attachedImages.length
                  ? busy
                    ? colors.card
                    : colors.primary
                  : colors.card,
              borderWidth: busy || draft.trim() || attachedImages.length ? 0 : 1,
              borderColor: colors.border,
              opacity: pressed ? 0.8 : 1,
            })}
            accessibilityLabel={busy ? "Stop" : "Send"}
          >
            {busy ? (
              <Feather name="square" size={16} color={colors.foreground} />
            ) : (
              <Feather
                name="arrow-up"
                size={18}
                color={
                  draft.trim() || attachedImages.length
                    ? "#fff"
                    : colors.mutedForeground
                }
              />
            )}
          </Pressable>
        </View>
        </>
        ) : null}
      </KeyboardAvoidingView>
      {statusPick && coachPremiumUnlocked && isSignedIn ? <CoachPlayerStatus pick={statusPick} onClose={() => setStatusPick(null)} /> : null}
      {aiResearchEvent && coachPremiumUnlocked && isSignedIn ? <CoachAiResearchModal key={aiResearchEvent.eventId+"-"+aiResearchEvent.startsAt} event={aiResearchEvent} onClose={() => setAiResearchEvent(null)} /> : null}
    </View>
  );
}
