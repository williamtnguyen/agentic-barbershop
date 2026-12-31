import { config } from "@/config";
import { HUMAN_HEADER, HumanCheckError, humanPass } from "./human";

/**
 * What the server hands back with each reply (a code texted to confirm a number, say), to
 * send with the next message. Opaque here: the chat is stateless on the server.
 */
export type ChatState = Record<string, unknown>;

/** Exact details from Square, shown as a card under a reply. */
export type ChatCard =
  | {
      type: "services";
      services: { name: string; minutes: number; price: string; description?: string | null }[];
    }
  | {
      type: "times";
      service: string;
      days: { date: string; label: string; slots: { start: string; label: string }[] }[];
    }
  | {
      type: "booking";
      status: "booked" | "moved" | "cancelled";
      service: string;
      when: string;
      reference: string;
      /** Shown on the admin page only. */
      client?: string | null;
    }
  | {
      /** The owner's schedule, by day (admin chat). */
      type: "schedule";
      days: {
        date: string;
        label: string;
        bookings: { time: string; client: string; service: string; reference: string }[];
      }[];
    };

export interface ChatReply {
  reply: string;
  state?: ChatState;
  cards?: ChatCard[];
}

export class ChatError extends Error {}

/** Posts that need the bot check's pass (lib/human.ts); the server lists the same ones. */
const NEEDS_HUMAN = new Set([
  "/chat",
  "/chat/suggestions",
  "/consult/read",
  "/bookings",
  "/bookings/code",
  "/waitlist",
  "/visits/session",
  "/admin/session",
]);

/** `headers` plus the bot check's pass, for a post to a protected path. */
async function withHumanPass(
  path: string,
  init: RequestInit | undefined,
  fresh = false,
): Promise<RequestInit | undefined> {
  if (init?.method !== "POST" || !NEEDS_HUMAN.has(path)) return init;
  const pass = await humanPass(fresh);
  if (!pass) return init;
  return { ...init, headers: { ...(init.headers as Record<string, string> | undefined), [HUMAN_HEADER]: pass } };
}

/** The request body: the new message, the conversation before it, and the last state. */
function chatBody(message: string, history: Turn[], state?: ChatState) {
  return JSON.stringify({
    message,
    ...(history.length ? { history } : {}),
    ...(state ? { state } : {}),
  });
}

/**
 * Send one message to the front desk, with the conversation before it (oldest first) and
 * the state from the previous reply.
 */
export async function sendChat(message: string, history: Turn[] = [], state?: ChatState): Promise<ChatReply> {
  const post: RequestInit = {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: chatBody(message, history, state),
  };
  let response: Response;
  try {
    response = await fetch(`${config.apiBaseUrl}/chat`, await withHumanPass("/chat", post));
    // A pass that ran out: get a new one and send once more.
    if (response.status === 428) {
      response = await fetch(`${config.apiBaseUrl}/chat`, await withHumanPass("/chat", post, true));
    }
  } catch (err) {
    if (err instanceof HumanCheckError) throw new ChatError(err.message);
    throw new ChatError("Couldn't reach the front desk. Check your connection and try again.");
  }

  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    // Paused (503) or rate-limited (429): the server's own words say what to do instead.
    const told = [429, 503].includes(response.status) && typeof body.detail === "string" ? body.detail : null;
    throw new ChatError(
      told ??
        (response.status === 422
          ? "That message couldn't be sent. Keep it under 2,000 characters."
          : "The front desk didn't answer. Try again in a moment."),
    );
  }
  return { reply: body.reply, state: body.state, cards: Array.isArray(body.cards) ? body.cards : [] };
}

export interface Turn {
  who: "client" | "desk";
  text: string;
}

/** A pill the client can tap: sends its text, or with an action opens that tab instead. */
export interface Suggestion {
  text: string;
  action?: "consult" | "book" | null;
}

function isSuggestion(item: unknown): item is Suggestion {
  const s = item as Suggestion;
  return typeof s?.text === "string" && (s.action == null || s.action === "consult" || s.action === "book");
}

/** Short replies the client can tap next, from the latest turns. */
export async function getSuggestions(turns: Turn[]): Promise<Suggestion[]> {
  const body = await request<{ suggestions?: unknown }>("/chat/suggestions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ turns: turns.slice(-6) }),
  });
  const list = Array.isArray(body?.suggestions) ? body.suggestions : [];
  return list.filter(isSuggestion);
}

// --- Booking ----------------------------------------------------------------

export interface Service {
  id: string;
  name: string;
  minutes: number;
  price: string;
  description?: string | null;
}

export interface TimeSlot {
  start: string; // YYYY-MM-DDTHH:MM, shop-local
  label: string;
}

export interface BookingInput {
  serviceId: string;
  start: string;
  phone: string;
  firstName: string;
  lastName?: string;
  note?: string;
  /** Ticked "Text me updates and reminders" (optional). */
  smsConsent?: boolean;
  /** The code texted by sendBookingCode, with its token; needed while texting is on. */
  verification?: { code: string; token: string };
}

/**
 * Text a code proving the client holds this phone. `required: false` (texting not set up
 * yet) means book without one.
 */
/** Whether booking needs a texted code (texting is on), so the form can say so up front. */
export async function bookingNeedsCode(): Promise<boolean> {
  const body = await request<{ required?: unknown }>("/bookings/code");
  return body.required === true;
}

export async function sendBookingCode(phone: string): Promise<{ required: boolean; token: string | null }> {
  return request("/bookings/code", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ phone }),
  });
}

export interface BookingResult {
  bookingId: string;
  reference: string;
  service: string;
  start: string;
  when: string;
  client: string;
  /** Set when the client still owes for an earlier cut: what, and how to sort it out. */
  headsUp: string | null;
}

/** An API failure. `message` is safe to show; `status` is 0 for network failures. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${config.apiBaseUrl}${path}`, await withHumanPass(path, init));
    // A pass that ran out: get a new one and send once more.
    if (response.status === 428 && init?.method === "POST") {
      response = await fetch(`${config.apiBaseUrl}${path}`, await withHumanPass(path, init, true));
    }
  } catch (err) {
    if (err instanceof HumanCheckError) throw new ApiError(err.message, 403);
    throw new ApiError("Couldn't reach the shop. Check your connection and try again.", 0);
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = typeof body.detail === "string" ? body.detail : null;
    throw new ApiError(
      detail ??
        (response.status === 422
          ? "Check the highlighted details and try again."
          : "Something went wrong on our side. Try again in a moment."),
      response.status,
    );
  }
  return body as T;
}

export async function getServices(): Promise<Service[]> {
  const services = await request<unknown>("/services");
  if (!Array.isArray(services)) {
    throw new ApiError("Something went wrong on our side. Try again in a moment.", 500);
  }
  return services as Service[];
}

/** A service's soonest opening, and how many appointments still fit this week (today and the next 6 days). */
export interface NextOpening {
  serviceId: string;
  /** YYYY-MM-DDTHH:MM, shop-local; null when nothing is open for a month. */
  start: string | null;
  /** "Tomorrow, 12:00 PM" */
  label: string | null;
  openingsThisWeek: number;
}

export async function getNextOpenings(): Promise<NextOpening[]> {
  const body =
    await request<{ service_id: string; start: string | null; label: string | null; openings_this_week: number }[]>(
      "/availability/next",
    );
  return body.map((o) => ({
    serviceId: o.service_id,
    start: o.start,
    label: o.label,
    openingsThisWeek: o.openings_this_week,
  }));
}

export async function getOpenDays(serviceId: string, month: string): Promise<string[]> {
  const q = new URLSearchParams({ service_id: serviceId, month });
  return (await request<{ days: string[] }>(`/availability/days?${q}`)).days;
}

export async function getOpenTimes(serviceId: string, date: string): Promise<TimeSlot[]> {
  const q = new URLSearchParams({ service_id: serviceId, date });
  return (await request<{ slots: TimeSlot[] }>(`/availability?${q}`)).slots;
}

export async function createBooking(input: BookingInput): Promise<BookingResult> {
  const body = await request<{
    booking_id: string;
    reference: string;
    service: string;
    start: string;
    when: string;
    client: string;
    heads_up?: string | null;
  }>("/bookings", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      service_id: input.serviceId,
      start: input.start,
      phone: input.phone,
      first_name: input.firstName,
      last_name: input.lastName || undefined,
      note: input.note || undefined,
      sms_consent: input.smsConsent || undefined,
      verification: input.verification,
    }),
  });
  return {
    bookingId: body.booking_id,
    reference: body.reference,
    service: body.service,
    start: body.start,
    when: body.when,
    client: body.client,
    headsUp: body.heads_up ?? null,
  };
}

// --- Managing a booking (phone number + booking reference) ----------------------

export interface ManagedBooking {
  reference: string;
  serviceId: string | null;
  service: string;
  start: string;
  when: string;
  status: "booked" | "cancelled";
}

interface ManagedBookingBody {
  reference: string;
  service_id: string | null;
  service: string;
  start: string;
  when: string;
  status: "booked" | "cancelled";
}

async function manage(path: string, payload: Record<string, string>): Promise<ManagedBooking> {
  const body = await request<ManagedBookingBody>(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return {
    reference: body.reference,
    serviceId: body.service_id,
    service: body.service,
    start: body.start,
    when: body.when,
    status: body.status,
  };
}

export function lookupBooking(phone: string, reference: string) {
  return manage("/bookings/lookup", { phone, reference });
}

export function cancelBooking(phone: string, reference: string) {
  return manage("/bookings/cancel", { phone, reference });
}

export function rescheduleBooking(phone: string, reference: string, start: string) {
  return manage("/bookings/reschedule", { phone, reference, start });
}

// --- Visits (signed in with phone number + a booking reference) ------------------

export interface UpcomingVisit {
  reference: string;
  serviceId: string | null;
  service: string;
  /** Shop-local, YYYY-MM-DDTHH:MM. */
  start: string;
  when: string;
}

export interface PastVisit {
  reference: string;
  serviceId: string | null;
  service: string;
  date: string;
  note: string | null;
  /** Null when it isn't known (before payments were tracked, or Square can't say). */
  paid: boolean | null;
}

export interface Visits {
  firstName: string | null;
  clientSince: string | null;
  visitsThisYear: number;
  upcoming: UpcomingVisit[];
  past: PastVisit[];
}

/** A Visits sign-in, kept on the device: the token, and the number it's for. */
export interface VisitsSession {
  token: string;
  phone: string;
  expiresAt: number;
}

interface VisitsBody {
  first_name: string | null;
  client_since: string | null;
  visits_this_year: number;
  upcoming: { reference: string; service_id: string | null; service: string; start: string; when: string }[];
  past: {
    reference: string;
    service_id: string | null;
    service: string;
    date: string;
    note: string | null;
    paid: boolean | null;
  }[];
}

function toVisits(body: VisitsBody): Visits {
  return {
    firstName: body.first_name,
    clientSince: body.client_since,
    visitsThisYear: body.visits_this_year,
    upcoming: body.upcoming.map((v) => ({
      reference: v.reference,
      serviceId: v.service_id,
      service: v.service,
      start: v.start,
      when: v.when,
    })),
    past: body.past.map((v) => ({
      reference: v.reference,
      serviceId: v.service_id,
      service: v.service,
      date: v.date,
      note: v.note,
      paid: v.paid,
    })),
  };
}

export async function signInToVisits(
  phone: string,
  reference: string,
): Promise<{ session: VisitsSession; visits: Visits }> {
  const body = await request<{ token: string; expires_in: number; visits: VisitsBody }>("/visits/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ phone, reference }),
  });
  return {
    session: { token: body.token, phone, expiresAt: Date.now() / 1000 + body.expires_in },
    visits: toVisits(body.visits),
  };
}

/** The signed-in client's visits. A 401 means the sign-in ended (status kept on the error). */
export async function getVisits(token: string): Promise<Visits> {
  return toVisits(await request<VisitsBody>("/visits", { headers: { "X-Visits-Session": token } }));
}

export type LeaderboardId = "visits" | "tenure" | "streak";

export interface LeaderboardEntry {
  rank: number;
  name: string;
  value: string;
  you: boolean;
  /** The numbers behind the label, for the charts. */
  visits: number;
  /** Months in a row. */
  streak: number;
  /** The month of their first visit, "2023-02-01". */
  since: string;
}

export interface LeaderboardBoard {
  board: LeaderboardId;
  entries: LeaderboardEntry[];
  /** Signed in: their place, on the board or (if they haven't joined) where they'd be. */
  yourRank: number | null;
  yourValue: string | null;
}

/** The shop's own numbers, no names. */
export interface ShopNumbers {
  /** Cuts since the first one. */
  total: number;
  /** The first cut, "2024-01-21". */
  since: string | null;
  /** The last 52 weeks, oldest first, each from the Sunday it starts on ("2026-12-13"). */
  weeks: { start: string; cuts: number }[];
  /** Every year since the first cut. */
  years: { year: number; cuts: number }[];
  /** Cuts in each calendar month, Jan to Dec, all years together. */
  months: number[];
  /** Booked hours in all; null until the daily job saves them. */
  hours: number | null;
}

/** How the visits board's top 5 got there, month by month. */
export interface RankRace {
  /** "2026-01", oldest first, this month (so far) last. */
  months: string[];
  /** Today's top by visits, each with their rank at the end of each month (null before their first visit). */
  people: { name: string; you: boolean; ranks: (number | null)[] }[];
}

export interface Leaderboard {
  boards: LeaderboardBoard[];
  /** Null until the daily job has saved visits per month. */
  race: RankRace | null;
  /** Null until the daily job has saved cuts per day. */
  shop: ShopNumbers | null;
  signedIn: boolean;
  onBoard: boolean;
  /** The name the board shows them as: "Marcus T.". */
  shownAs: string | null;
}

interface LeaderboardBody {
  boards: {
    board: LeaderboardId;
    entries: LeaderboardEntry[];
    your_rank: number | null;
    your_value: string | null;
  }[];
  shop?: ShopNumbers | null;
  race?: RankRace | null;
  signed_in: boolean;
  on_board: boolean;
  shown_as: string | null;
}

function toLeaderboard(body: LeaderboardBody): Leaderboard {
  return {
    boards: body.boards.map((b) => ({
      board: b.board,
      entries: b.entries,
      yourRank: b.your_rank,
      yourValue: b.your_value,
    })),
    shop: body.shop ?? null,
    race: body.race ?? null,
    signedIn: body.signed_in,
    onBoard: body.on_board,
    shownAs: body.shown_as,
  };
}

/** The shop leaderboard; with a Visits sign-in it adds the client's own spot. */
export async function getLeaderboard(token: string | null): Promise<Leaderboard> {
  const headers: Record<string, string> = token ? { "X-Visits-Session": token } : {};
  return toLeaderboard(await request<LeaderboardBody>("/visits/leaderboard", { headers }));
}

/** Join or leave the leaderboard. */
export async function chooseLeaderboard(token: string, on: boolean): Promise<Leaderboard> {
  const body = await request<LeaderboardBody>("/visits/leaderboard", {
    method: "PUT",
    headers: { "content-type": "application/json", "X-Visits-Session": token },
    body: JSON.stringify({ on }),
  });
  return toLeaderboard(body);
}

// --- Admin (owner) --------------------------------------------------------------

export interface AdminSession {
  token: string;
  expiresAt: number; // seconds since epoch
}

/** How a booking was paid, from Square. `undoable`: recorded from the admin page. */
export interface BookingPayment {
  method: string;
  amount_cents: number;
  undoable: boolean;
}

/** What the owner can record; a card goes through the Square app. */
export const PAYMENT_METHODS = ["Venmo", "Zelle", "Cash", "Other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export interface ScheduledBooking {
  id: string;
  reference: string;
  start: string;
  time: string;
  service: string;
  client: string;
  phone: string | null;
  note: string | null;
  price_cents: number | null;
  payment: BookingPayment | null;
}

export interface ScheduleDay {
  date: string;
  bookings: ScheduledBooking[];
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

export async function adminSignIn(password: string): Promise<AdminSession> {
  const body = await request<{ token: string; expires_at: number }>("/admin/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  return { token: body.token, expiresAt: body.expires_at };
}

export interface Schedule {
  days: ScheduleDay[];
  /** False when Square's payments couldn't be read, so paid or not is unknown. */
  paymentsTracked: boolean;
}

export async function getSchedule(token: string, start: string, days = 1): Promise<Schedule> {
  const q = new URLSearchParams({ start, days: String(days) });
  const body = await request<{ days: ScheduleDay[]; payments_tracked?: boolean }>(`/admin/schedule?${q}`, {
    headers: bearer(token),
  });
  return { days: body.days, paymentsTracked: body.payments_tracked ?? false };
}

/** One Square profile of a client listed as having more than one. */
export interface ClientProfile {
  id: string;
  name: string;
  email: string | null;
  /** The day it was made, YYYY-MM-DD, when Square says. */
  created: string | null;
  /** Where new bookings go. */
  main: boolean;
}

/** A client with more than one Square profile for their phone number, main profile first. */
export interface DuplicateClient {
  phone: string;
  profiles: ClientProfile[];
}

/** A sign-in link's token for a client's Visits, for the owner to send them. */
export async function makeVisitsLink(token: string, phone: string): Promise<string> {
  const body = await request<{ token: string }>("/admin/visits-link", {
    method: "POST",
    headers: { "content-type": "application/json", ...bearer(token) },
    body: JSON.stringify({ phone }),
  });
  return `${window.location.origin}/visits#signin=${encodeURIComponent(body.token)}`;
}

/** What the leaderboard has saved: settled months are counted up to `until` (YYYY-MM-DD). */
export interface LeaderboardCounts {
  until: string | null;
  /** When the saved counts were last brought up to date (ISO, UTC). */
  builtAt: string | null;
  clients: number;
  /** When the count that's running now started, if one is (ISO, UTC). */
  runningSince: string | null;
}

export async function getLeaderboardCounts(token: string): Promise<LeaderboardCounts> {
  const body = await request<{
    until: string | null;
    built_at: string | null;
    clients: number;
    running_since?: string | null;
  }>("/admin/leaderboard", { headers: bearer(token) });
  return { until: body.until, builtAt: body.built_at, clients: body.clients, runningSince: body.running_since ?? null };
}

/** Recount the leaderboard from scratch in the background. */
export async function rebuildLeaderboard(token: string): Promise<void> {
  await request<unknown>("/admin/leaderboard/rebuild", { method: "POST", headers: bearer(token) });
}

/** A client at the top of the leaderboard (or hidden from it), for hiding by hand. */
export interface BoardClient {
  phone: string;
  name: string;
  visits: number;
  hidden: boolean;
}

export async function getBoardClients(token: string): Promise<BoardClient[]> {
  const body = await request<{ clients: BoardClient[] }>("/admin/leaderboard/clients", { headers: bearer(token) });
  return body.clients;
}

/** Hide a client from the leaderboard, or show them again (on every profile with their number). */
export async function setClientHidden(token: string, phone: string, hidden: boolean): Promise<BoardClient[]> {
  const body = await request<{ clients: BoardClient[] }>("/admin/leaderboard/hidden", {
    method: "PUT",
    headers: { "content-type": "application/json", ...bearer(token) },
    body: JSON.stringify({ phone, hidden }),
  });
  return body.clients;
}

/** Cuts the owner added by hand for a client, for cuts booked outside the app. */
export interface AddedClient {
  phone: string;
  /** As the board shows them; null if they no longer have a booked visit. */
  name: string | null;
  booked: number;
  added: number;
  note: string;
}

export async function getAddedCuts(token: string): Promise<AddedClient[]> {
  const body = await request<{ clients: AddedClient[] }>("/admin/leaderboard/added", { headers: bearer(token) });
  return body.clients;
}

/** Set a client's added cuts (replacing what was there; 0 takes them off). */
/** For someone who never booked through the app: their name, and maybe the year they started. */
export interface NewClient {
  name: string;
  sinceYear: number | null;
}

export async function setAddedCuts(
  token: string,
  phone: string,
  cuts: number,
  note: string,
  newClient: NewClient | null = null,
): Promise<AddedClient[]> {
  const body = await request<{ clients: AddedClient[] }>("/admin/leaderboard/added", {
    method: "PUT",
    headers: { "content-type": "application/json", ...bearer(token) },
    body: JSON.stringify({
      phone,
      cuts,
      note,
      ...(newClient ? { name: newClient.name, since_year: newClient.sinceYear } : {}),
    }),
  });
  return body.clients;
}

export async function getDuplicateClients(token: string): Promise<DuplicateClient[]> {
  const body = await request<{ clients: DuplicateClient[] }>("/admin/clients/duplicates", { headers: bearer(token) });
  return body.clients;
}

const paymentPath = (bookingId: string) => `/admin/bookings/${encodeURIComponent(bookingId)}/payment`;

/** Mark a booking paid: Square records the cash, Venmo or Zelle against it. */
export function markPaid(token: string, bookingId: string, method: PaymentMethod, amountCents: number) {
  return request<BookingPayment>(paymentPath(bookingId), {
    method: "PUT",
    headers: { "content-type": "application/json", ...bearer(token) },
    body: JSON.stringify({ method, amount_cents: amountCents }),
  });
}

/** Mark a booking unpaid: Square shows the recorded payment as refunded. */
export async function markUnpaid(token: string, bookingId: string): Promise<void> {
  await request<unknown>(paymentPath(bookingId), { method: "DELETE", headers: bearer(token) });
}

/** Talk to the owner's assistant. A 401 means the session ended (status kept on the error). */
export async function sendAdminChat(token: string, message: string, history: Turn[] = []): Promise<ChatReply> {
  const body = await request<{ reply: string; cards?: ChatCard[] }>("/admin/chat", {
    method: "POST",
    headers: { "content-type": "application/json", ...bearer(token) },
    body: chatBody(message, history),
  });
  return { reply: body.reply, cards: Array.isArray(body.cards) ? body.cards : [] };
}

// --- Consultation ------------------------------------------------------------------

export interface FaceProfileRequest {
  length_to_cheek_width: number;
  forehead_to_cheek_width: number;
  jaw_to_cheek_width: number;
  chin_to_jaw_width: number;
  temple_to_cheek_width: number;
  jaw_angle_deg: number;
  chin_length_to_face_length: number;
  lower_to_middle_third: number;
  hairline: { upper_third_of_face: number; temple_recession: number } | null;
  hairline_hidden: boolean;
}

export interface FaceProfile {
  shapes: { shape: string; confidence: number }[];
  regions: Record<string, string>;
  prototype_shape: string;
  summary: string;
}

export async function getFaceProfile(body: FaceProfileRequest): Promise<FaceProfile> {
  return request<FaceProfile>("/consult/profile", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export type HairTexture = "straight" | "wavy" | "curly" | "coily";

export interface Hair {
  texture?: HairTexture;
  density?: "fine" | "medium" | "thick";
  thinning?: boolean;
  /** Current length on top, from the photo. */
  current_top_inches?: number;
}

export interface StylePreferences {
  maintenance?: "low" | "medium" | "high";
  jaw?: "soften" | "emphasize";
  beard?: "yes" | "no" | "maybe";
  /** Classic keeps to everyday cuts; bold opens up statement cuts. */
  look?: "classic" | "bold";
}

export interface StyleRecommendation {
  cut_id: string;
  cut: string;
  sides_id: string;
  sides: string;
  beard_id: string | null;
  beard: string | null;
  score: number;
  weeks_between_cuts: number;
  /** 0: can be cut today; more: months to grow the top first; null: current length unknown. */
  months_to_grow: number | null;
  /** Plain words the client can say in the chair. */
  ask_for: string;
  /** The same, for the top alone. */
  cut_ask_for?: string;
  /** The technical spec for the barber. */
  barber_notes: { top: string; sides: string; beard: string | null };
  reasons: { principle: string; text: string }[];
  cautions: string[];
  /** The shop's own photos of this cut, oldest first; empty until the owner adds some. */
  photos: string[];
  /** The same, with videos as videos; missing from a server older than this page. */
  media?: { kind: "photo" | "video"; url: string; poster: string | null }[];
  /** Every way the sides can go, the recommended one marked; for building the cut. */
  side_options?: SideOption[];
  /** Beards to pick from, the recommended one marked; empty when they said no beard. */
  beard_options?: BeardOption[];
  /** How well it suits this client, and how much of what their face asks for it gives (0-100). */
  fit?: StyleFit;
  match?: number;
  /** A statement cut: the bold option, unless the client asked for something bold. */
  statement?: boolean;
}

/** What a face asks of a haircut, in a few words: "Height on top", "Close sides". */
export interface Ask {
  dimension: string;
  label: string;
}

export interface Picks {
  /** Strongest first; empty for a face with nothing to correct. */
  asks_for: Ask[];
  picks: StyleRecommendation[];
}

export interface SideOption {
  id: string;
  name: string;
  kind: "scissor" | "even" | "taper" | "fade" | "undercut";
  level: "low" | "mid" | "high" | "drop" | "burst" | null;
  weeks_between_cuts: number;
  ask_for: string;
  barber_notes: string;
  recommended: boolean;
  /** Why the recommended one suits this face. */
  why: string | null;
}

export interface BeardOption {
  id: string;
  name: string;
  ask_for: string;
  barber_notes: string;
  recommended: boolean;
}

export async function getPicks(face: FaceProfileRequest, hair: Hair, preferences: StylePreferences): Promise<Picks> {
  const body = await request<Picks | StyleRecommendation[]>("/consult/picks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ face, hair, preferences }),
  });
  // The picks alone, as /consult/styles answers.
  return Array.isArray(body) ? { asks_for: [], picks: body } : body;
}

/** A style in the public gallery: one that's on, with the shop's photos and videos of it. */
export interface GalleryStyle {
  cut_id: string;
  cut: string;
  /** What to ask for, in the client's words. */
  ask_for: string;
  /** In the owner's order; empty until the owner adds some. */
  media: { kind: "photo" | "video"; url: string; poster: string | null }[];
  /** Which face shapes it suits, from the consult's own rules; oval to triangle. */
  fit: Partial<Record<FaceShape, StyleFit>>;
  /** The hair it holds in, straight to coily. */
  textures: HairTexture[];
  /** Inches it needs on top. */
  min_top_inches: number;
  /** Holds its shape best in thick hair. */
  needs_density: boolean;
  /** Fewest and most weeks between cuts, whichever sides. */
  weeks_between_cuts: [number, number];
}

export type FaceShape = "oval" | "round" | "square" | "oblong" | "heart" | "diamond" | "triangle";

/** How well one style suits this client's scanned face and hair. */
export interface PersonalFit {
  cut_id: string;
  fit: StyleFit;
  /** Why it suits them, or (when it doesn't) what works against it. */
  reasons: string[];
  cautions: string[];
  /** False when their hair texture won't hold it. */
  holds: boolean;
  /** Months to grow the top out first; null when the length on top isn't known. */
  months_to_grow: number | null;
  /** How much of what their face asks for it gives, 0-100 (missing from older servers). */
  match?: number;
}

/** Every style that's on, rated for one scan. The measurements are used for this request only. */
export async function getFit(face: FaceProfileRequest, hair: Hair): Promise<PersonalFit[]> {
  return request<PersonalFit[]>("/consult/fit", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ face, hair }),
  });
}
export type StyleFit = "great" | "good" | "neutral" | "avoid";

/** Every style that's on, the most photographed first. */
export async function getGallery(): Promise<GalleryStyle[]> {
  return request<GalleryStyle[]>("/consult/gallery");
}

/** How a cut shapes the face, on the dimensions the consult scores (-2 to 2). */
export type StyleEffects = Partial<
  Record<"height" | "side_width" | "forehead_cover" | "softness" | "jaw_fullness" | "chin_length", number>
>;

/** A cut in the shop's catalog, with the shop's photos of it. */
export interface StylePhotos {
  id: string;
  name: string;
  photos: StyleMedia[];
  /** The consult picks it. */
  on: boolean;
  /** Added by the owner. */
  custom: boolean;
  /** A custom cut's built-in starting point. */
  like: string | null;
  /** A built-in cut the owner changed. */
  edited: boolean;
  ask_for: string;
  barber_notes: string;
  effects: StyleEffects;
}

export interface StyleEdit {
  on: boolean;
  name: string;
  ask_for: string;
  barber_notes: string;
  effects: StyleEffects;
}

export function editStyle(token: string, styleId: string, edit: StyleEdit): Promise<StylePhotos> {
  return request<StylePhotos>(`/admin/styles/${encodeURIComponent(styleId)}`, {
    method: "PUT",
    headers: { "content-type": "application/json", ...bearer(token) },
    body: JSON.stringify(edit),
  });
}

export function addStyle(token: string, like: string, edit: StyleEdit): Promise<StylePhotos> {
  return request<StylePhotos>("/admin/styles", {
    method: "POST",
    headers: { "content-type": "application/json", ...bearer(token) },
    body: JSON.stringify({ like, ...edit }),
  });
}

/** A built-in style the owner deleted, there to bring back. */
export interface DeletedStyle {
  id: string;
  name: string;
}

/** The shop's styles, and the built-in ones it deleted. */
export interface StyleCatalog {
  styles: StylePhotos[];
  deleted: DeletedStyle[];
}

/** Delete a style and its photos (a built-in one can be brought back with resetStyle). */
export function removeStyle(token: string, styleId: string): Promise<StyleCatalog> {
  return request<StyleCatalog>(`/admin/styles/${encodeURIComponent(styleId)}`, {
    method: "DELETE",
    headers: bearer(token),
  });
}

/** Put a built-in style back as it was; brings back one that was deleted. */
export function resetStyle(token: string, styleId: string): Promise<StyleCatalog> {
  return request<StyleCatalog>(`/admin/styles/${encodeURIComponent(styleId)}/reset`, {
    method: "POST",
    headers: bearer(token),
  });
}

export function getStylePhotos(token: string): Promise<StyleCatalog> {
  return request<StyleCatalog>("/admin/styles", { headers: bearer(token) });
}

/** Add a photo of a cut (a base64 JPEG), only with the client's OK. Returns the style. */
export function addStylePhoto(token: string, styleId: string, jpegBase64: string): Promise<StylePhotos> {
  return request<StylePhotos>(`/admin/styles/${encodeURIComponent(styleId)}/photos`, {
    method: "POST",
    headers: { "content-type": "application/json", ...bearer(token) },
    body: JSON.stringify({ photo: jpegBase64, consent: true }),
  });
}

/** A photo or video of a cut, for the admin page. */
export interface StyleMedia {
  id: string;
  url: string;
  kind?: "photo" | "video";
  /** A video's still. */
  poster?: string | null;
  source?: "upload" | "instagram";
  permalink?: string | null;
}

/**
 * Add a video of a cut from the phone, only with the client's OK: the API hands out a
 * link, the video goes straight to storage on it (too big for the API), then the API lists
 * it with its poster. `onProgress` gets 0 to 1 as it sends.
 */
export async function addStyleVideo(
  token: string,
  styleId: string,
  video: Blob,
  contentType: "video/mp4" | "video/quicktime",
  posterBase64: string | null,
  onProgress: (sent: number) => void = () => {},
): Promise<StylePhotos> {
  const path = `/admin/styles/${encodeURIComponent(styleId)}/videos`;
  const link = await request<{ video_id: string; upload_url: string; headers: Record<string, string> }>(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...bearer(token) },
    body: JSON.stringify({ content_type: contentType }),
  });
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", link.upload_url);
    for (const [name, value] of Object.entries(link.headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error("The video didn't upload. Try again."));
    xhr.onerror = () => reject(new Error("The video didn't upload. Check your connection and try again."));
    xhr.send(video);
  });
  return request<StylePhotos>(`${path}/done`, {
    method: "POST",
    headers: { "content-type": "application/json", ...bearer(token) },
    body: JSON.stringify({ video_id: link.video_id, content_type: contentType, poster: posterBase64, consent: true }),
  });
}

/** One of the shop's Instagram posts (or one photo or video of a carousel). */
export interface InstagramPost {
  id: string;
  kind: "photo" | "video";
  thumb: string;
  permalink: string | null;
  taken_at: string | null;
  /** False when Instagram doesn't share the file (often a reel with licensed music). */
  can_add: boolean;
}

/** Whether Instagram still accepts the saved connection. */
export interface InstagramCheck {
  connected: boolean;
  working: boolean;
  /** What Instagram said, when it doesn't. */
  problem: string | null;
}

export function checkInstagram(token: string): Promise<InstagramCheck> {
  return request("/admin/instagram/check", { headers: bearer(token) });
}

export interface InstagramStatus {
  /** The Meta app is set up, so connecting can work. */
  ready: boolean;
  connected: boolean;
  username: string | null;
}

export function getInstagramStatus(token: string): Promise<InstagramStatus> {
  return request("/admin/instagram", { headers: bearer(token) });
}

/** Where to send the owner to connect the shop's Instagram with Meta, once. */
export async function connectInstagram(token: string): Promise<string> {
  const body = await request<{ url: string }>("/admin/instagram/connect", { method: "POST", headers: bearer(token) });
  return body.url;
}

export function disconnectInstagram(token: string): Promise<InstagramStatus> {
  return request("/admin/instagram", { method: "DELETE", headers: bearer(token) });
}

export function getInstagramPosts(
  token: string,
  after: string | null = null,
): Promise<{ connected: boolean; posts: InstagramPost[]; next: string | null }> {
  const query = after ? `?after=${encodeURIComponent(after)}` : "";
  return request(`/admin/instagram/posts${query}`, { headers: bearer(token) });
}

/** Copy one of the shop's Instagram posts onto a style. */
export function addFromInstagram(token: string, styleId: string, postId: string): Promise<StylePhotos> {
  return request<StylePhotos>(`/admin/styles/${encodeURIComponent(styleId)}/instagram`, {
    method: "POST",
    headers: { "content-type": "application/json", ...bearer(token) },
    body: JSON.stringify({ post_id: postId }),
  });
}

export function removeStylePhoto(token: string, styleId: string, photoId: string): Promise<StylePhotos> {
  return request<StylePhotos>(`/admin/styles/${encodeURIComponent(styleId)}/photos/${encodeURIComponent(photoId)}`, {
    method: "DELETE",
    headers: bearer(token),
  });
}

/** Put a style's photos in a new order (every one, by id); the first is the one clients see first. */
export function reorderStylePhotos(token: string, styleId: string, photoIds: string[]): Promise<StylePhotos> {
  return request<StylePhotos>(`/admin/styles/${encodeURIComponent(styleId)}/photos/order`, {
    method: "PUT",
    headers: { "content-type": "application/json", ...bearer(token) },
    body: JSON.stringify({ ids: photoIds }),
  });
}

/** What one photo shows of the client's hair. Empty fields mean the model couldn't tell. */
export interface HairRead {
  texture: HairTexture | null;
  density: "fine" | "medium" | "thick" | null;
  thinning: boolean;
  top_length_inches: number | null;
  beard: "none" | "stubble" | "short" | "full" | null;
  note: string;
}

async function base64Of(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Send one JPEG for a hair read. The server uses it for this request only. */
export async function readHair(photo: Blob): Promise<HairRead> {
  return request<HairRead>("/consult/read", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ photo: await base64Of(photo) }),
  });
}

/** Full days for a service in the coming weeks, to offer the waitlist on (texting on). */
export async function getWaitlistDays(serviceId: string): Promise<{ date: string; label: string }[]> {
  const body = await request<{ available?: boolean; days?: { date: string; label: string }[] }>(
    `/waitlist/days?${new URLSearchParams({ service_id: serviceId })}`,
  );
  return body.available && Array.isArray(body.days) ? body.days : [];
}

/** Get a text if a spot opens on `day`. Needs the code from sendBookingCode. */
export async function joinWaitlist(input: {
  phone: string;
  day: string;
  firstName?: string;
  verification: { code: string; token: string };
}): Promise<{ date: string; label: string }> {
  return request("/waitlist", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      phone: input.phone,
      day: input.day,
      first_name: input.firstName || undefined,
      verification: input.verification,
    }),
  });
}

/** The owner's assistant's key to the payments API (docs/PAYMENTS_API.md); never the key itself. */
export interface PaymentsApiKey {
  active: boolean;
  /** The key's last four characters, to tell keys apart. */
  hint: string | null;
  created: string | null;
}

export function getPaymentsApiKey(token: string): Promise<PaymentsApiKey> {
  return request("/admin/payments-api-key", { headers: bearer(token) });
}

/** A new key, shown this once (only its hash is kept). Any old key stops working. */
export function makePaymentsApiKey(token: string): Promise<PaymentsApiKey & { key: string }> {
  return request("/admin/payments-api-key", { method: "POST", headers: bearer(token) });
}

export function revokePaymentsApiKey(token: string): Promise<PaymentsApiKey> {
  return request("/admin/payments-api-key", { method: "DELETE", headers: bearer(token) });
}
