"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { MessageCircle, Search, BadgePercent, RefreshCw } from "lucide-react";
import { format, parseISO } from "date-fns";
import { ar } from "date-fns/locale";
import clsx from "clsx";
import { createClient } from "@/lib/supabase/client";
import { useHub } from "./store";
import { EmptyState, fmtNum } from "@/components/ui";

/* ---------- data ---------- */
type ListId = "inrange" | "young";
type Segment = "trial_booked" | "trial_offered" | "age_known" | "ready_now" | "turns5_2027" | "later";
type Status = "new" | "sent" | "replied" | "trial" | "registered" | "not_interested";

type Lead = {
  id: string;
  phone: string;
  list: ListId;
  segment: Segment;
  child_age: string;
  first_contact: string | null;
  turns5: string;
  info: string;
  offer_fit: boolean;
  status: Status;
  note: string;
  contacted_at: string | null;
  contacted_by: string | null;
  created_at: string;
  updated_at: string;
};
type Match = { phone: string; subscribed: boolean; new_trial: boolean; player_names: string | null };

/** how many first messages the team sends per day, so replies stay manageable */
const DAILY_TARGET = 30;

const LISTS: { id: ListId; label: string; hint: string }[] = [
  { id: "inrange", label: "أطفال 5 إلى 8", hint: "سألوا وما اشتركوا" },
  { id: "young", label: "الصغار اللي كبروا", hint: "كان الطفل أصغر من 5" },
];

const SEGMENTS: Record<Segment, { label: string; list: ListId; order: number }> = {
  trial_booked: { label: "حجزوا تجربة وما اشتركوا", list: "inrange", order: 1 },
  trial_offered: { label: "انعرضت تجربة وما حجزوا", list: "inrange", order: 2 },
  age_known: { label: "ما انعرضت عليهم تجربة", list: "inrange", order: 3 },
  ready_now: { label: "جاهزين الحين (4 ونص وأكثر)", list: "young", order: 1 },
  turns5_2027: { label: "يكملون 5 خلال 2027", list: "young", order: 2 },
  later: { label: "2028 وبعدها", list: "young", order: 3 },
};

const STATUSES: { id: Status; label: string; tone: string }[] = [
  { id: "new", label: "ما انرسل له", tone: "bg-silver-100 text-ink-2" },
  { id: "sent", label: "انرسل له", tone: "bg-ice-100 text-navy" },
  { id: "replied", label: "رد", tone: "bg-navy-100 text-navy" },
  { id: "trial", label: "حجز تجربة", tone: "bg-gold-100 text-navy-900" },
  { id: "registered", label: "سجّل", tone: "bg-gold text-navy-900" },
  { id: "not_interested", label: "مو مهتم", tone: "bg-error-100 text-error" },
];
const statusMeta = (s: Status) => STATUSES.find((x) => x.id === s) ?? STATUSES[0];

/** the registration offer mentioned to leads marked as a fit for it */
const OFFER_LINE = "وعندنا عرض للتسجيل الجديد: أول شهر 35 د.ك بدل 45.";

/**
 * Training hours by age: 5 pm is for ages 5–6 (4½ can join), 6 pm is for ages 7–9.
 * The age is free text ("6، وأخوه 9", "قريب 5", "روضة 2"), so read the ages 4–9 out of it.
 */
function hourPhrase(childAge: string) {
  const ages = (childAge.match(/\d+/g) ?? []).map(Number).filter((n) => n >= 4 && n <= 9);
  const young = ages.some((n) => n <= 6);
  const old = ages.some((n) => n >= 7);
  if (young && old) return "الساعة 5 للصغير والساعة 6 للكبير";
  if (old) return "الساعة 6";
  return "الساعة 5";
}

/** age filter, by training hour: 5 pm is ages 5–6, 6 pm is ages 7–9 */
type AgeBand = "5-6" | "7-9";
const AGE_BANDS: { id: AgeBand; label: string; min: number; max: number }[] = [
  { id: "5-6", label: "5 إلى 6 (الساعة 5)", min: 5, max: 6 },
  { id: "7-9", label: "7 إلى 9 (الساعة 6)", min: 7, max: 9 },
];

/** true when any child written in the free-text age (the brother too) falls in the band */
function inAgeBand(childAge: string, band: AgeBand) {
  const b = AGE_BANDS.find((x) => x.id === band);
  if (!b) return true;
  return (childAge.match(/\d+/g) ?? []).map(Number).some((n) => n >= b.min && n <= b.max);
}

/** the WhatsApp text that opens pre-filled — still editable before sending */
function messageFor(lead: Lead, sender: string) {
  const hi = `هلا والله 👋 معك ${sender} من STRIKE.`;
  const offer = lead.offer_fit ? ` ${OFFER_LINE}` : "";
  const hour = hourPhrase(lead.child_age);
  const slot = " يناسبكم الإثنين ولا الأربعاء؟";
  switch (lead.segment) {
    case "trial_booked":
      return `${hi} ولدكم حجز عندنا حصة تجريبية وما كملنا، وحبيت أسأل عنه. احنا الحين بواحة مشرف وحصته ${hour}.${offer} أحجز له الإثنين ولا الأربعاء؟`;
    case "trial_offered":
      return `${hi} كلمتونا قبل عن تمارين الكورة لولدكم. احنا الحين بواحة مشرف وحصته ${hour}، وأول حصة تجربة ببلاش.${offer}${slot}`;
    case "age_known":
      return `${hi} سألتونا قبل عن تمارين الكورة لولدكم، وحبيت أبلغكم إن فئته متوفرة عندنا بواحة مشرف، ${hour}. أول حصة تجربة ببلاش.${offer}${slot}`;
    case "ready_now":
      return `${hi} كلمتونا قبل وكان البطل صغير شوي. الحين صار عمره مناسب يجرب ويانا بواحة مشرف، حصة الساعة 5، وأول حصة تجربة ببلاش.${offer}${slot}`;
    case "turns5_2027":
      return `${hi} كلمتونا قبل وكان البطل صغير شوي. جم صار عمره الحين؟ إذا كمل 4 ونص نحجز له حصة تجربة ببلاش.`;
    case "later":
      return `${hi} كلمتونا قبل عن البطل وكان صغير. حبيت أطمن عليه، ومكانه محفوظ عندنا أول ما يقرب من 5 سنوات 🌟`;
  }
}

/** 96555278785 → 5527 8785 */
function prettyPhone(phone: string) {
  const local = phone.startsWith("965") ? phone.slice(3) : phone;
  return local.length === 8 ? `${local.slice(0, 4)} ${local.slice(4)}` : local;
}

const dayLabel = (d: string | null) => (d ? format(parseISO(d), "d MMMM", { locale: ar }) : "");

/* ---------- tab ---------- */
export default function RetargetTab() {
  const { me, notify } = useHub();
  const supabase = useMemo(() => createClient(), []);
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [matches, setMatches] = useState<Record<string, Match>>({});
  const [list, setList] = useState<ListId>("inrange");
  const [segment, setSegment] = useState<Segment | "all">("all");
  const [status, setStatus] = useState<Status | "all">("all");
  const [age, setAge] = useState<AgeBand | "all">("all");
  const [offerOnly, setOfferOnly] = useState(false);
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const sender = me.name.trim().split(/\s+/)[0] || "فريق";

  const load = useCallback(async () => {
    const [rows, found] = await Promise.all([
      supabase.from("mk_retarget").select("*").order("first_contact", { ascending: false }),
      supabase.rpc("mk_retarget_matches"),
    ]);
    if (rows.error) {
      notify("تعذر تحميل قائمة إعادة الاستهداف");
      return;
    }
    setLeads((rows.data ?? []) as Lead[]);
    const map: Record<string, Match> = {};
    ((found.data ?? []) as Match[]).forEach((m) => {
      map[m.phone] = m;
    });
    setMatches(map);
  }, [supabase, notify]);

  // first load + live changes from the other person working the list
  useEffect(() => {
    const first = setTimeout(load, 0);
    const ch = supabase
      .channel("mk-retarget")
      .on("postgres_changes", { event: "*", schema: "public", table: "mk_retarget" }, (payload) => {
        if (payload.eventType === "DELETE") {
          const id = (payload.old as { id?: string }).id;
          setLeads((cur) => (cur ? cur.filter((l) => l.id !== id) : cur));
          return;
        }
        const row = payload.new as Lead;
        setLeads((cur) => {
          if (!cur) return cur;
          return cur.some((l) => l.id === row.id) ? cur.map((l) => (l.id === row.id ? row : l)) : [row, ...cur];
        });
      })
      .subscribe();
    return () => {
      clearTimeout(first);
      supabase.removeChannel(ch);
    };
  }, [supabase, load]);

  async function patch(lead: Lead, values: Partial<Lead>) {
    setLeads((cur) => (cur ? cur.map((l) => (l.id === lead.id ? { ...l, ...values } : l)) : cur));
    const { error } = await supabase.from("mk_retarget").update(values).eq("id", lead.id);
    if (error) {
      setLeads((cur) => (cur ? cur.map((l) => (l.id === lead.id ? lead : l)) : cur));
      notify("تعذر الحفظ — تحقق من الاتصال وحاول مرة ثانية");
    }
  }

  /** opening WhatsApp counts as "sent" the first time */
  function onWhatsApp(lead: Lead) {
    if (lead.status === "new") patch(lead, { status: "sent", contacted_at: new Date().toISOString(), contacted_by: me.id });
  }

  async function refreshResults() {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }

  /** the players register wins over the manual status: a subscribed guardian is a registration */
  const effective = useCallback(
    (l: Lead): Status => {
      const m = matches[l.phone];
      if (m?.subscribed) return "registered";
      if (m?.new_trial && (l.status === "new" || l.status === "sent" || l.status === "replied")) return "trial";
      return l.status;
    },
    [matches],
  );

  const all = useMemo(() => leads ?? [], [leads]);
  const stats = useMemo(() => {
    const scope = all.filter((l) => l.list === list);
    const st = scope.map(effective);
    const sent = st.filter((s) => s !== "new").length;
    return {
      total: scope.length,
      sent,
      replied: st.filter((s) => s === "replied" || s === "trial" || s === "registered").length,
      trial: st.filter((s) => s === "trial" || s === "registered").length,
      registered: st.filter((s) => s === "registered").length,
      offer: scope.filter((l) => l.offer_fit).length,
    };
  }, [all, list, effective]);

  const visible = useMemo(() => {
    const q = query.replace(/\s+/g, "");
    return all
      .filter((l) => l.list === list)
      .filter((l) => segment === "all" || l.segment === segment)
      .filter((l) => age === "all" || inAgeBand(l.child_age, age))
      .filter((l) => status === "all" || effective(l) === status)
      .filter((l) => !offerOnly || l.offer_fit)
      .filter((l) => !q || l.phone.includes(q) || l.info.includes(query.trim()) || l.note.includes(query.trim()))
      .sort((a, b) => SEGMENTS[a.segment].order - SEGMENTS[b.segment].order || String(b.first_contact).localeCompare(String(a.first_contact)));
  }, [all, list, segment, age, status, offerOnly, query, effective]);

  const sentToday = useMemo(() => {
    const today = format(new Date(), "yyyy-MM-dd");
    return all.filter((l) => l.contacted_at && format(parseISO(l.contacted_at), "yyyy-MM-dd") === today).length;
  }, [all]);

  const registered = useMemo(() => all.filter((l) => effective(l) === "registered"), [all, effective]);
  const segmentsHere = (Object.keys(SEGMENTS) as Segment[]).filter((s) => SEGMENTS[s].list === list).sort((a, b) => SEGMENTS[a].order - SEGMENTS[b].order);

  if (leads === null) {
    return <div className="card p-8 text-center text-ink-2 text-sm">جارٍ تحميل القائمة…</div>;
  }

  return (
    <div className="flex flex-col gap-4">
      {/* which list */}
      <div className="grid grid-cols-2 gap-2">
        {LISTS.map((l) => {
          const n = all.filter((x) => x.list === l.id).length;
          return (
            <button
              key={l.id}
              onClick={() => {
                setList(l.id);
                setSegment("all");
                setAge("all");
              }}
              className={clsx("rounded-2xl border px-3 py-3 text-start transition", list === l.id ? "bg-navy border-navy text-white shadow" : "bg-white border-silver-200 text-navy hover:border-ice")}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-extrabold text-[15px]">{l.label}</span>
                <span className={clsx("num font-bold text-[18px]", list === l.id ? "text-ice" : "text-ink-2")}>{n}</span>
              </div>
              <div className={clsx("text-xs mt-0.5", list === l.id ? "text-white/70" : "text-ink-2")}>{l.hint}</div>
            </button>
          );
        })}
      </div>

      {/* results */}
      <div className="card p-4">
        <div className="flex items-center justify-between gap-3 mb-3">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-navy font-extrabold text-[15px]">النتائج</span>
            <span className={clsx("chip px-2 py-0.5 text-[12px] font-bold", sentToday >= DAILY_TARGET ? "bg-gold text-navy-900" : "bg-ice-100 text-navy")}>
              رسائل اليوم <span className="num">{sentToday}</span> من <span className="num">{DAILY_TARGET}</span>
            </span>
          </div>
          <button onClick={refreshResults} className="btn-ghost h-8 px-2 text-xs" title="تحديث من سجل اللاعبين" disabled={refreshing}>
            <RefreshCw size={14} className={refreshing ? "animate-spin" : undefined} /> تحديث
          </button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          <Stat label="بالقائمة" value={stats.total} />
          <Stat label="انرسل لهم" value={stats.sent} of={stats.total} />
          <Stat label="ردوا" value={stats.replied} of={stats.sent} />
          <Stat label="حجزوا تجربة" value={stats.trial} of={stats.sent} />
          <Stat label="سجّلوا" value={stats.registered} of={stats.sent} gold />
        </div>
        {registered.length > 0 && (
          <div className="mt-3 rounded-xl bg-gold-100 px-3 py-2 text-[13px] text-navy-900">
            <span className="font-extrabold">سجّلوا من القائمة: </span>
            {registered.map((l, i) => (
              <span key={l.id}>
                {i > 0 && "، "}
                <span className="num" dir="ltr">{prettyPhone(l.phone)}</span>
                {matches[l.phone]?.player_names ? ` (${matches[l.phone]?.player_names})` : ""}
              </span>
            ))}
          </div>
        )}
        <p className="text-ink-2 text-xs mt-3">
          &quot;سجّل&quot; و&quot;حجز تجربة&quot; يتحدثون تلقائياً أول ما ينضاف اللاعب برقم ولي أمره في سجل اللاعبين.
        </p>
      </div>

      {/* filters */}
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-1.5">
          <Chip active={segment === "all"} onClick={() => setSegment("all")}>
            الكل
          </Chip>
          {segmentsHere.map((s) => (
            <Chip key={s} active={segment === s} onClick={() => setSegment(s)}>
              {SEGMENTS[s].label} <span className="num opacity-70">{all.filter((l) => l.segment === s).length}</span>
            </Chip>
          ))}
        </div>
        {list === "inrange" && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-ink-2 text-xs font-bold">العمر</span>
            <Chip active={age === "all"} onClick={() => setAge("all")}>
              كل الأعمار
            </Chip>
            {AGE_BANDS.map((b) => (
              <Chip key={b.id} active={age === b.id} onClick={() => setAge(b.id)}>
                {b.label} <span className="num opacity-70">{all.filter((l) => l.list === list && inAgeBand(l.child_age, b.id)).length}</span>
              </Chip>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative flex-1 min-w-[180px]">
            <Search size={16} className="absolute top-1/2 -translate-y-1/2 start-3 text-ink-2 pointer-events-none" />
            <input className="field ps-9" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="بحث برقم أو ملاحظة" inputMode="search" />
          </label>
          <select className="field w-auto" value={status} onChange={(e) => setStatus(e.target.value as Status | "all")} aria-label="الحالة">
            <option value="all">كل الحالات</option>
            {STATUSES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
          <button
            onClick={() => setOfferOnly((v) => !v)}
            className={clsx("chip px-3 min-h-[42px] text-[13px] font-bold", offerOnly ? "bg-gold text-navy-900" : "bg-white border border-silver-200 text-navy hover:border-ice")}
            aria-pressed={offerOnly}
          >
            <BadgePercent size={15} /> ينفع لهم العرض <span className="num opacity-70">{stats.offer}</span>
          </button>
        </div>
      </div>

      {/* the list */}
      {visible.length === 0 ? (
        <EmptyState title="ما في أرقام بهالتصفية" hint="غيّر الشريحة أو العمر أو الحالة." />
      ) : (
        <div className="grid gap-2.5 lg:grid-cols-2">
          {visible.map((l) => (
            <LeadCard key={l.id} lead={l} status={effective(l)} match={matches[l.phone]} sender={sender} onWhatsApp={() => onWhatsApp(l)} onPatch={(v) => patch(l, v)} />
          ))}
        </div>
      )}
      <p className="text-ink-2 text-xs text-center">
        <span className="num">{fmtNum(visible.length)}</span> رقم معروض. زر الواتساب يفتح المحادثة برسالة جاهزة تقدر تعدلها قبل الإرسال.
      </p>
    </div>
  );
}

/* ---------- pieces ---------- */
function Stat({ label, value, of, gold }: { label: string; value: number; of?: number; gold?: boolean }) {
  const pct = of !== undefined && of > 0 ? Math.round((value / of) * 100) : null;
  return (
    <div className={clsx("rounded-xl border px-3 py-2", gold ? "border-gold bg-gold-100/60" : "border-silver-200")}>
      <div className="text-ink-2 text-xs font-bold">{label}</div>
      <div className="flex items-baseline gap-1.5">
        <span className="num text-navy font-bold text-[22px] leading-tight">{fmtNum(value)}</span>
        {pct !== null && <span className="num text-ink-2 text-xs">{pct}%</span>}
      </div>
    </div>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} className={clsx("chip px-3 py-1.5 text-[13px] gap-1.5", active ? "bg-navy text-white" : "bg-white border border-silver-200 text-navy hover:border-ice")}>
      {children}
    </button>
  );
}

function LeadCard({
  lead,
  status,
  match,
  sender,
  onWhatsApp,
  onPatch,
}: {
  lead: Lead;
  status: Status;
  match?: Match;
  sender: string;
  onWhatsApp: () => void;
  onPatch: (values: Partial<Lead>) => void;
}) {
  const [note, setNote] = useState(lead.note);
  const [seenNote, setSeenNote] = useState(lead.note);
  // a note saved by someone else replaces the local draft
  if (lead.note !== seenNote) {
    setSeenNote(lead.note);
    setNote(lead.note);
  }
  const meta = statusMeta(status);
  const auto = !!match?.subscribed || (!!match?.new_trial && status === "trial" && lead.status !== "trial");
  const href = `https://wa.me/${lead.phone}?text=${encodeURIComponent(messageFor(lead, sender))}`;

  return (
    <div className={clsx("card p-3.5 flex flex-col gap-2.5", status === "registered" && "ring-2 ring-gold")}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="num text-navy font-bold text-[19px] leading-none" dir="ltr">
              {prettyPhone(lead.phone)}
            </span>
            <span className={clsx("chip px-2 py-0.5 text-[12px] font-bold", meta.tone)}>{meta.label}</span>
            {lead.offer_fit && (
              <span className="chip px-2 py-0.5 text-[12px] font-bold bg-gold-100 text-navy-900" title="ينفع له العرض">
                <BadgePercent size={12} /> عرض
              </span>
            )}
          </div>
          <div className="text-[13px] text-ink-2 mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5">
            <span>
              العمر: <b className="text-navy">{lead.child_age || "—"}</b>
            </span>
            {lead.first_contact && <span>أول تواصل: {dayLabel(lead.first_contact)}</span>}
            {lead.turns5 && (
              <span>
                يكمل 5: <b className="text-navy">{lead.turns5}</b>
              </span>
            )}
          </div>
          <div className="text-[12px] text-ink-2 mt-0.5">{SEGMENTS[lead.segment].label}</div>
          {lead.info && <div className="text-[13px] text-navy mt-1 font-bold">{lead.info}</div>}
          {match?.player_names && (status === "registered" || status === "trial") && <div className="text-[12px] text-ink-2 mt-0.5">بسجل اللاعبين: {match.player_names}</div>}
        </div>
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={onWhatsApp}
          className="shrink-0 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#1FA855] text-white font-bold text-[14px] px-3.5 min-h-[44px] hover:brightness-95 active:brightness-90"
        >
          <MessageCircle size={18} /> واتساب
        </a>
      </div>
      <div className="flex gap-2">
        <select
          className="field w-auto text-[13px]"
          value={lead.status}
          onChange={(e) => {
            const next = e.target.value as Status;
            onPatch(next !== "new" && !lead.contacted_at ? { status: next, contacted_at: new Date().toISOString() } : { status: next });
          }}
          aria-label="الحالة"
          disabled={!!match?.subscribed}
          title={auto ? "تحدثت تلقائياً من سجل اللاعبين" : undefined}
        >
          {STATUSES.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
        <input
          className="field flex-1 min-w-0 text-[13px]"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => {
            if (note.trim() !== lead.note) onPatch({ note: note.trim() });
          }}
          placeholder="ملاحظة"
        />
      </div>
    </div>
  );
}
