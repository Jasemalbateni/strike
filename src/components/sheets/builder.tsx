"use client";

/* ورقة التمرين — editor (right) + live A4 preview (left), exported to PDF via the browser's print.
 * Visuals are a 1:1 port of the STRIKE drill-sheet HTML; this adds: coach from the logged-in profile,
 * saving to Supabase, and "حصة كاملة" mode (several drills → cover page + one page per drill). */

import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { ArrowDown, ArrowRight, ArrowUp, BadgeCheck, Pencil, PenTool, Plus, Printer, RefreshCw, Save, Send, Trash2, Trophy, Undo2, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { useConfirm } from "@/components/confirm";
import { Modal } from "@/components/ui";
import { BoardStatic } from "@/components/drills/render";
import { exportBoardPlainPng } from "@/components/drills/export";
import { boardDims, parseBoard } from "@/lib/drills/board";
import type { Board } from "@/lib/drills/types";
import { PHYSICAL, cleanPhysical, physicalLine, type PhysicalKey } from "@/lib/physical";
import { fmtDate, isMatch, KIND_LABEL, lines, MATCH_FORMATS, newDrill, newMatch, SHEET_AGES, SHEET_CATEGORIES, SHEET_INTENSITY, SHEET_STATUS_LABEL, totalMinutes, type DrillSheet, type SheetDrill, type SheetKind, type SheetStatus } from "@/lib/sheets";
import "./sheet.css";

export type SheetMe = { id: string; name: string; canApprove: boolean; isOwner: boolean };

/** a drawing from the studio (drills table) */
export type Drawing = { id: string; title: string; board: unknown; updated_at?: string };

type Props = {
  sheet: DrillSheet | null;
  me: SheetMe;
  authorName?: string;
  reviewerName?: string;
  today: string;
  /** opened with ?kind=session */
  initialKind?: SheetKind;
  /** opened from the library on a given drill of a session */
  initialActive?: number;
  /** opened from the studio: "إنشاء ورقة من هذا الرسم" */
  fromDrawing?: Drawing | null;
  /** open read-only (library view); a small "تعديل" button switches to the editor */
  initialView?: boolean;
};

const DIAGRAM_MAX = 1600;
const BUCKET = "drill-sheets";

export default function SheetBuilder({ sheet, me, authorName, reviewerName, today, initialKind, initialActive, fromDrawing, initialView }: Props) {
  const router = useRouter();
  const confirm = useConfirm();
  const supabase = useMemo(() => createClient(), []);

  const [id, setId] = useState<string | null>(sheet?.id ?? null);
  const [kind, setKind] = useState<SheetKind>(sheet?.kind ?? initialKind ?? "drill");
  const [title, setTitle] = useState(sheet?.title ?? "");
  const [date, setDate] = useState(sheet?.session_date ?? today);
  const [ageGroup, setAgeGroup] = useState(sheet?.age_group ?? SHEET_AGES[0]);
  const [drills, setDrills] = useState<SheetDrill[]>(() => {
    if (sheet?.drills?.length) return sheet.drills;
    const d = newDrill();
    if (fromDrawing) {
      d.title = fromDrawing.title;
      d.drill_id = fromDrawing.id;
    }
    return [d];
  });
  const [active, setActive] = useState(Math.max(0, Math.min(initialActive ?? 0, (sheet?.drills?.length ?? 1) - 1)));
  const [status, setStatus] = useState<SheetStatus>(sheet?.status ?? "draft");
  const [reviewNote, setReviewNote] = useState(sheet?.review_note ?? "");
  const [returnOpen, setReturnOpen] = useState(false);
  /** drawing picker target: the active drill's diagram, or the session's pitch setup */
  const [pickOpen, setPickOpen] = useState<false | "drill" | "layout">(false);
  /** index = drill to receive the diagram; -1 = the session's pitch setup */
  const [rendering, setRendering] = useState<{ board: Board; drillId: string; index: number } | null>(null);
  const [layoutImg, setLayoutImg] = useState(sheet?.layout_img ?? "");
  const [layoutDrillId, setLayoutDrillId] = useState<string | null>(sheet?.layout_drill_id ?? null);
  const layoutFileRef = useRef<HTMLInputElement>(null);
  const renderRef = useRef<HTMLDivElement>(null);
  const [dirty, setDirty] = useState(!!fromDrawing);
  const [viewing, setViewing] = useState(!!initialView && !!sheet);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [over, setOver] = useState(false);
  const [toast, setToast] = useState<{ text: string; tone?: "ok" | "err" } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const coach = authorName || me.name;
  const isAuthor = !sheet || sheet.author_id === me.id;
  // mirrors the SQL policies: coaches edit their own until approved; approvers edit anything submitted (or their own)
  const canEdit = !sheet ? true : me.canApprove ? status !== "draft" || isAuthor : isAuthor && status !== "approved";
  const readOnly = !canEdit;

  const cur = drills[Math.min(active, drills.length - 1)];

  function flash(text: string, tone: "ok" | "err" = "ok") {
    setToast({ text, tone });
    window.setTimeout(() => setToast((t) => (t?.text === text ? null : t)), 2600);
  }

  /* ---------- scale the A4 page to narrow screens ---------- */
  const wrapRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const mm = 96 / 25.4;
    const update = () => setScale(Math.min(1, el.clientWidth / (210 * mm)));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!initialView || !initialActive) return;
    const el = document.getElementById(`ds-page-${initialActive + (kind === "session" ? 1 : 0)}`);
    el?.scrollIntoView({ block: "start" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  /* ---------- drill editing ---------- */
  function patch(p: Partial<SheetDrill>) {
    setDrills((a) => a.map((d, i) => (i === active ? { ...d, ...p } : d)));
    setDirty(true);
  }
  function field<K extends keyof SheetDrill>(k: K) {
    return (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => patch({ [k]: e.target.value } as Partial<SheetDrill>);
  }
  function addDrill(match = false) {
    setDrills((a) => {
      const d = match ? newMatch() : newDrill();
      d.age = ageGroup;
      return [...a, d];
    });
    setActive(drills.length);
    setDirty(true);
  }
  const curIsMatch = isMatch(cur);
  const curPhys = cleanPhysical(cur.phys, cur.phys2);
  function setPhys(k: string) {
    patch(cleanPhysical(k, cur.phys2));
  }
  function togglePhys2(k: PhysicalKey) {
    patch({ phys2: curPhys.phys2.includes(k) ? curPhys.phys2.filter((x) => x !== k) : [...curPhys.phys2, k] });
  }
  async function removeDrill(i: number) {
    if (drills.length <= 1) return;
    const d = drills[i];
    if ((d.title || d.img || d.desc) && !(await confirm({ title: "حذف هذا التمرين من الحصة؟", message: d.title || "تمرين بدون اسم", confirmText: "حذف", danger: true }))) return;
    setDrills((a) => a.filter((_, j) => j !== i));
    setActive((x) => Math.max(0, Math.min(x > i ? x - 1 : x, drills.length - 2)));
    setDirty(true);
  }
  function move(i: number, dir: -1 | 1) {
    const j = i + dir;
    if (j < 0 || j >= drills.length) return;
    setDrills((a) => {
      const b = [...a];
      [b[i], b[j]] = [b[j], b[i]];
      return b;
    });
    setActive(j);
    setDirty(true);
  }
  function switchKind(k: SheetKind) {
    if (k === kind) return;
    if (k === "drill" && drills.length > 1) {
      confirm({ title: "التحويل إلى تمرين واحد", message: "يُحتفظ بالتمرين الأول فقط، وتُحذف بقية تمارين الحصة من هذه الورقة.", confirmText: "تحويل", danger: true }).then((ok) => {
        if (!ok) return;
        setDrills((a) => [a.find((d) => !isMatch(d)) ?? newDrill()]);
        setActive(0);
        setKind("drill");
        setDirty(true);
      });
      return;
    }
    setKind(k);
    setDirty(true);
  }

  /* ---------- diagram upload: shrink on the device, store in Supabase storage ---------- */
  async function setImage(file: File | null | undefined) {
    if (!file || !file.type.startsWith("image/")) return;
    setUploading(true);
    try {
      const blob = await shrink(file);
      const path = `${me.id}/${crypto.randomUUID()}.jpg`;
      const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: "image/jpeg", upsert: false });
      if (error) throw error;
      const { data } = supabase.storage.from(BUCKET).getPublicUrl(path);
      patch({ img: data.publicUrl });
    } catch {
      flash("تعذّر رفع الصورة — تحقق من الاتصال", "err");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }
  /* pitch setup (optional, sessions): an uploaded picture of how the drills sit on the pitch */
  async function setLayoutImage(file: File | null | undefined) {
    if (!file || !file.type.startsWith("image/")) return;
    setUploading(true);
    try {
      const blob = await shrink(file);
      const path = `${me.id}/${crypto.randomUUID()}.jpg`;
      const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: "image/jpeg", upsert: false });
      if (error) throw error;
      const { data } = supabase.storage.from(BUCKET).getPublicUrl(path);
      setLayoutImg(data.publicUrl);
      setLayoutDrillId(null);
      setDirty(true);
    } catch {
      flash("تعذّر رفع الصورة — تحقق من الاتصال", "err");
    } finally {
      setUploading(false);
      if (layoutFileRef.current) layoutFileRef.current.value = "";
    }
  }
  /* render a studio drawing (SVG) → PNG → storage → diagram of drill `index` (or the pitch setup when index = -1) */
  useEffect(() => {
    if (!rendering) return;
    const host = renderRef.current;
    const svg = host?.querySelector("svg");
    if (!svg) return;
    let cancelled = false;
    (async () => {
      setUploading(true);
      try {
        const { W, H } = boardDims(rendering.board);
        const blob = await exportBoardPlainPng(svg, W, H);
        if (!blob) throw new Error("render");
        const path = `${me.id}/${crypto.randomUUID()}.png`;
        const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: "image/png", upsert: false });
        if (error) throw error;
        const { data } = supabase.storage.from(BUCKET).getPublicUrl(path);
        if (cancelled) return;
        if (rendering.index < 0) {
          setLayoutImg(data.publicUrl);
          setLayoutDrillId(rendering.drillId);
        } else {
          setDrills((a) => a.map((d, i) => (i === rendering.index ? { ...d, img: data.publicUrl, drill_id: rendering.drillId } : d)));
        }
        setDirty(true);
      } catch {
        if (!cancelled) flash("تعذّر تحويل الرسم إلى صورة", "err");
      } finally {
        if (!cancelled) {
          setUploading(false);
          setRendering(null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rendering]);

  // opened from the studio: render that drawing straight into the first drill
  const [rendering0] = useState(() => (fromDrawing && !sheet ? { board: parseBoard(fromDrawing.board), drillId: fromDrawing.id, index: 0 } : null));
  useEffect(() => {
    if (rendering0) queueMicrotask(() => setRendering(rendering0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* A sheet can be saved with drawings linked but no pictures yet (a session prepared outside the browser,
   * where a drawing cannot be turned into an image). On open, render every missing picture — the pitch setup
   * and each drill — one after the other, then save, so nobody has to press «تحديث من الرسم» drill by drill. */
  const autoTried = useRef<Set<string>>(new Set());
  const autoBusy = useRef(false);
  const [autoTick, setAutoTick] = useState(0);
  const [autoFilled, setAutoFilled] = useState(0);
  useEffect(() => {
    if (!sheet || readOnly || rendering || uploading || autoBusy.current) return;
    let next: { key: string; drillId: string; index: number } | null = null;
    if (kind === "session" && layoutDrillId && !layoutImg && !autoTried.current.has("layout")) next = { key: "layout", drillId: layoutDrillId, index: -1 };
    else {
      const i = drills.findIndex((d) => !!d.drill_id && !d.img && !autoTried.current.has(d.id));
      if (i >= 0) next = { key: drills[i].id, drillId: drills[i].drill_id as string, index: i };
    }
    if (!next) return;
    const job = next;
    autoTried.current.add(job.key);
    autoBusy.current = true;
    (async () => {
      const { data } = await supabase.from("drills").select("id, board").eq("id", job.drillId).maybeSingle();
      autoBusy.current = false;
      if (!data) return setAutoTick((n) => n + 1); // the drawing is gone: move on to the next one
      setAutoFilled((n) => n + 1);
      setRendering({ board: parseBoard(data.board), drillId: data.id, index: job.index });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rendering, uploading, drills, layoutImg, layoutDrillId, autoTick, readOnly]);
  // once the queue is empty, keep what was rendered
  const autoSaved = useRef(0);
  useEffect(() => {
    if (!autoFilled || autoFilled === autoSaved.current || rendering || uploading || autoBusy.current || saving || readOnly) return;
    const pending = (kind === "session" && !!layoutDrillId && !layoutImg && !autoTried.current.has("layout")) || drills.some((d) => !!d.drill_id && !d.img && !autoTried.current.has(d.id));
    if (pending) return;
    autoSaved.current = autoFilled;
    persist().then((ok) => ok && flash("أُضيفت الرسومات للورقة"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoFilled, autoTick, rendering, uploading, drills, layoutImg, saving]);

  function useDrawing(d: Drawing) {
    const target = pickOpen;
    setPickOpen(false);
    if (target === "layout") {
      setRendering({ board: parseBoard(d.board), drillId: d.id, index: -1 });
      return;
    }
    setRendering({ board: parseBoard(d.board), drillId: d.id, index: active });
    if (!cur.title) patch({ title: d.title });
  }
  async function refreshLayoutFromDrawing() {
    if (!layoutDrillId) return;
    const { data } = await supabase.from("drills").select("id, title, board").eq("id", layoutDrillId).maybeSingle();
    if (!data) return flash("الرسم ما عاد موجود", "err");
    setRendering({ board: parseBoard(data.board), drillId: data.id, index: -1 });
  }
  async function refreshFromDrawing() {
    if (!cur.drill_id) return;
    const { data } = await supabase.from("drills").select("id, title, board").eq("id", cur.drill_id).maybeSingle();
    if (!data) return flash("الرسم ما عاد موجود", "err");
    setRendering({ board: parseBoard(data.board), drillId: data.id, index: active });
  }

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const it = Array.from(e.clipboardData?.items ?? []).find((i) => i.type.startsWith("image/"));
      if (it) setImage(it.getAsFile());
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
  function onDrop(e: DragEvent) {
    e.preventDefault();
    setOver(false);
    setImage(e.dataTransfer.files[0]);
  }

  /* ---------- persistence ---------- */
  async function persist(nextStatus?: SheetStatus, note?: string): Promise<boolean> {
    const sheetTitle = (kind === "session" ? title : drills[0].title).trim();
    if (!sheetTitle) {
      flash(kind === "session" ? "اكتب اسم الحصة أولاً" : "اكتب اسم التمرين أولاً", "err");
      return false;
    }
    if (nextStatus === "pending" || nextStatus === "approved") {
      const missing = drills.find((d) => !d.title.trim());
      if (missing) {
        flash("كل تمرين يحتاج اسماً قبل الإرسال", "err");
        return false;
      }
    }
    setSaving(true);
    const payload = {
      kind,
      title: sheetTitle,
      session_date: date || null,
      age_group: kind === "session" ? ageGroup : drills[0].age,
      drills: drills.map((d) => ({ ...d, title: d.title.trim() })),
      layout_img: kind === "session" ? layoutImg : "",
      layout_drill_id: kind === "session" ? layoutDrillId : null,
      ...(nextStatus ? { status: nextStatus } : {}),
      ...(note !== undefined ? { review_note: note } : {}),
    };
    const res = id
      ? await supabase.from("drill_sheets").update(payload).eq("id", id).select("id, status, review_note").single()
      : await supabase.from("drill_sheets").insert({ ...payload, status: nextStatus ?? "draft" }).select("id, status, review_note").single();
    setSaving(false);
    if (res.error || !res.data) {
      flash("تعذّر الحفظ — تحقق من الاتصال", "err");
      return false;
    }
    const wasNew = !id;
    setId(res.data.id);
    setStatus(res.data.status as SheetStatus);
    setReviewNote(res.data.review_note ?? "");
    setDirty(false);
    if (wasNew) window.history.replaceState(null, "", `/sheets/${res.data.id}`);
    return true;
  }
  async function save() {
    if (readOnly || saving) return;
    // a new sheet by an approver goes straight to the library; everything else keeps its status
    const ok = await persist(!id && me.canApprove ? "approved" : undefined);
    if (ok) flash(status === "approved" || (!id && me.canApprove) ? "تم الحفظ في المكتبة" : "تم الحفظ");
  }
  async function submit() {
    const ok = await persist("pending");
    if (ok) flash("أُرسل للاعتماد");
  }
  async function approve() {
    const ok = await persist("approved");
    if (ok) flash("اعتُمد وأُضيف للمكتبة");
  }
  async function sendBack(note: string) {
    const ok = await persist("returned", note);
    if (ok) {
      setReturnOpen(false);
      flash("أُرجع للمدرب مع الملاحظة");
    }
  }
  async function remove() {
    if (!id) return;
    if (!(await confirm({ title: "حذف الورقة؟", message: "تُحذف الورقة وكل تمارينها. ما ينفع التراجع.", confirmText: "حذف", danger: true }))) return;
    const { error } = await supabase.from("drill_sheets").delete().eq("id", id);
    if (error) return flash("تعذّر الحذف", "err");
    setDirty(false);
    router.push("/drills");
  }
  async function reset() {
    if (!(await confirm({ title: "مسح كل البيانات والبدء من جديد؟", confirmText: "مسح", danger: true }))) return;
    setTitle("");
    setDate(today);
    setDrills([newDrill()]);
    setActive(0);
    setDirty(true);
  }
  async function leave() {
    if (dirty && !(await confirm({ title: "تغييرات غير محفوظة", message: "تبي تطلع بدون حفظ؟ بتضيع آخر التعديلات.", confirmText: "خروج بدون حفظ" }))) return;
    setDirty(false);
    router.push("/drills");
  }
  function exportPdf() {
    const t = kind === "session" ? title : drills[0].title;
    const prev = document.title;
    document.title = `${drills[0].code ? drills[0].code + " — " : ""}${t || "STRIKE"}`;
    window.print();
    window.setTimeout(() => (document.title = prev), 1000);
  }

  const canSubmit = !me.canApprove && canEdit && (status === "draft" || status === "returned") && !!id;
  const canApproveNow = me.canApprove && canEdit && !!id && (status === "pending" || status === "returned" || (status === "draft" && isAuthor));

  let banner: React.ReactNode = null;
  if (id && status === "pending" && me.canApprove && !isAuthor) {
    banner = (
      <div className="ds-banner gold" data-print-hide>
        <span className="grow">بانتظار اعتمادك{authorName ? ` — أرسلها ${authorName}` : ""}. تقدر تعدّل عليها قبل الاعتماد.</span>
        <button type="button" className="ds-btn" onClick={approve}>
          <BadgeCheck size={15} /> اعتماد
        </button>
        <button type="button" className="ds-btn sub" onClick={() => setReturnOpen(true)}>
          <Undo2 size={15} /> إرجاع
        </button>
      </div>
    );
  } else if (id && status === "pending" && isAuthor && !me.canApprove) {
    banner = <div className="ds-banner ice" data-print-hide>أُرسلت للاعتماد — بانتظار المالك أو مدير الفرع. تقدر تكمل تعديل.</div>;
  } else if (id && status === "returned" && isAuthor) {
    banner = (
      <div className="ds-banner error" data-print-hide>
        <span className="grow">
          أُرجعت للتعديل{reviewerName ? ` من ${reviewerName}` : ""}: <b>{reviewNote || "بدون ملاحظة"}</b>
        </span>
        {canSubmit && (
          <button type="button" className="ds-btn" onClick={submit}>
            <Send size={15} /> إرسال مرة ثانية
          </button>
        )}
      </div>
    );
  } else if (id && status === "approved" && !me.canApprove) {
    banner = <div className="ds-banner ice" data-print-hide>هذه الورقة في مكتبة التمارين. التعديل بعد الاعتماد يكون من المالك أو مدير الفرع.</div>;
  }

  const pages: React.ReactNode[] = [];
  if (kind === "session") pages.push(<CoverPage key="cover" title={title} date={date} age={ageGroup} coach={coach} drills={drills} layout={layoutImg} />);
  drills.forEach((d, i) => {
    const kicker = kind === "session" ? `${title || "حصة تدريبية"} · ${isMatch(d) ? "مباراة" : "تمرين"} ${i + 1} من ${drills.length}` : `${d.cat} · فئة ${d.age}`;
    pages.push(isMatch(d) ? <MatchPage key={d.id} d={d} date={date} coach={coach} kicker={kicker} /> : <DrillPage key={d.id} d={d} date={date} coach={coach} kicker={kicker} />);
  });

  return (
    <div className="ds">
      <header className="ds-topbar" data-print-hide>
        <button type="button" className="ds-btn ghost" onClick={leave} aria-label="رجوع" style={{ padding: "8px 10px" }}>
          <ArrowRight size={18} />
        </button>
        <h1>{viewing ? (kind === "session" ? title || "حصة تدريبية" : drills[0]?.title || "ورقة تمرين") : "إنشاء ورقة تمرين"}</h1>
        <span className="en hidden sm:inline">DRILL SHEET</span>
        {!viewing && (
        <div className="ds-seg" role="tablist" aria-label="نوع الورقة">
          {(["drill", "session"] as SheetKind[]).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={kind === k} className={clsx(kind === k && "on")} onClick={() => switchKind(k)} disabled={readOnly}>
              {KIND_LABEL[k]}
            </button>
          ))}
        </div>
        )}
        {id && <span className={clsx("ds-status", status)}>{SHEET_STATUS_LABEL[status]}</span>}
        <span className="spacer" />
        {viewing && canEdit && (
          <button type="button" className="ds-btn ghost" onClick={() => setViewing(false)}>
            <Pencil size={15} /> تعديل
          </button>
        )}
        {!viewing && !readOnly && (
          <button type="button" className="ds-btn" onClick={save} disabled={saving}>
            <Save size={16} /> {saving ? "جارٍ الحفظ…" : !id && me.canApprove ? "حفظ في المكتبة" : "حفظ"}
          </button>
        )}
        {!viewing && canSubmit && (
          <button type="button" className="ds-btn gold" onClick={submit} disabled={saving}>
            <Send size={16} /> إرسال للاعتماد
          </button>
        )}
        {!viewing && canApproveNow && (
          <button type="button" className="ds-btn gold" onClick={approve} disabled={saving}>
            <BadgeCheck size={16} /> اعتماد
          </button>
        )}
        <button type="button" className="ds-btn ice" onClick={exportPdf}>
          <Printer size={16} /> تصدير PDF
        </button>
      </header>

      {!viewing && banner}

      <div className={clsx("ds-workspace", viewing && "view")}>
        {!viewing && (
        <aside className="ds-editor" aria-label="محرر التمرين">
          {kind === "session" && (
            <>
              <h2>بيانات الحصة</h2>
              <div className="ds-field">
                <label htmlFor="sTitle">اسم الحصة</label>
                <input id="sTitle" value={title} onChange={(e) => (setTitle(e.target.value), setDirty(true))} placeholder="مثال: حصة التمرير — الأسبوع 3" readOnly={readOnly} />
              </div>
              <div className="ds-row">
                <div className="ds-field">
                  <label htmlFor="sDate">التاريخ</label>
                  <input id="sDate" className="en" dir="ltr" type="date" value={date} onChange={(e) => (setDate(e.target.value), setDirty(true))} readOnly={readOnly} />
                </div>
                <div className="ds-field">
                  <label htmlFor="sAge">الفئة</label>
                  <select id="sAge" value={ageGroup} onChange={(e) => (setAgeGroup(e.target.value), setDirty(true))} disabled={readOnly}>
                    {SHEET_AGES.map((a) => (
                      <option key={a}>{a}</option>
                    ))}
                  </select>
                </div>
              </div>

              {(!readOnly || layoutImg) && (
                <>
                  <h2>
                    ترتيب الملعب <span className="ds-opt">اختياري</span>
                  </h2>
                  <label className="ds-drop compact">
                    <input ref={layoutFileRef} type="file" accept="image/*" onChange={(e) => setLayoutImage(e.target.files?.[0])} disabled={readOnly} />
                    {layoutImg ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img className="thumb" src={layoutImg} alt="" />
                    ) : (
                      <>
                        <strong>ارفع رسمة ترتيب الملعب</strong>
                        <br />
                        <span style={{ fontSize: 12 }}>توزيع تمارين الحصة على الملعب — تظهر في أول صفحة</span>
                      </>
                    )}
                  </label>
                  {!readOnly && (
                    <div className="ds-imgtools">
                      <button type="button" className="ds-btn" onClick={() => setPickOpen("layout")} disabled={uploading}>
                        <PenTool size={14} /> اختر من رسوماتي
                      </button>
                      {layoutDrillId && (
                        <button type="button" className="ds-btn" onClick={refreshLayoutFromDrawing} disabled={uploading} title="إعادة توليد الصورة من آخر نسخة من الرسم">
                          <RefreshCw size={14} /> تحديث من الرسم
                        </button>
                      )}
                      {layoutImg && (
                        <button type="button" className="ds-btn" onClick={() => (setLayoutImg(""), setLayoutDrillId(null), setDirty(true))}>
                          حذف الصورة
                        </button>
                      )}
                    </div>
                  )}
                </>
              )}

              <h2>تمارين الحصة</h2>
              <div className="ds-drills">
                {drills.map((d, i) => (
                  <div key={d.id} className={clsx("ds-drill-row", i === active && "on")} onClick={() => setActive(i)} role="button" tabIndex={0} onKeyDown={(e) => e.key === "Enter" && setActive(i)}>
                    <span className="n">{i + 1}</span>
                    {isMatch(d) && <Trophy size={14} style={{ color: "var(--ds-gold)", flex: "0 0 auto" }} />}
                    <span className={clsx("t", !d.title && "empty")}>{isMatch(d) ? `${d.title || "مباراة"}${d.format ? ` · ${d.format}` : ""}` : d.title || "تمرين بدون اسم"}</span>
                    {d.dur && <span className="d num">{d.dur} د</span>}
                    {!readOnly && (
                      <>
                        <button type="button" className="ds-icon" onClick={(e) => (e.stopPropagation(), move(i, -1))} disabled={i === 0} aria-label="تحريك لأعلى">
                          <ArrowUp size={15} />
                        </button>
                        <button type="button" className="ds-icon" onClick={(e) => (e.stopPropagation(), move(i, 1))} disabled={i === drills.length - 1} aria-label="تحريك لأسفل">
                          <ArrowDown size={15} />
                        </button>
                        <button type="button" className="ds-icon del" onClick={(e) => (e.stopPropagation(), removeDrill(i))} disabled={drills.length <= 1} aria-label="حذف">
                          <X size={15} />
                        </button>
                      </>
                    )}
                  </div>
                ))}
              </div>
              {!readOnly && (
                <div className="ds-row">
                  <button type="button" className="ds-add" onClick={() => addDrill(false)}>
                    <Plus size={16} /> إضافة تمرين
                  </button>
                  <button type="button" className="ds-add gold" onClick={() => addDrill(true)}>
                    <Trophy size={16} /> إضافة مباراة
                  </button>
                </div>
              )}
              <h2>
                {curIsMatch ? "بيانات المباراة" : "بيانات التمرين"} <span className="num">{active + 1}</span>
              </h2>
            </>
          )}
          {kind === "drill" && <h2>بيانات التمرين</h2>}

          <div className="ds-field">
            <label htmlFor="fTitle">{curIsMatch ? "اسم المباراة" : "اسم التمرين"}</label>
            <input id="fTitle" value={cur.title} onChange={field("title")} placeholder={curIsMatch ? "مثال: مباراة ختامية" : "مثال: تمرير واستقبال بين الأقماع"} readOnly={readOnly} />
          </div>
          {curIsMatch ? (
            <div className="ds-row">
              <div className="ds-field">
                <label htmlFor="fFormat">الصيغة</label>
                <select id="fFormat" value={MATCH_FORMATS.includes(cur.format ?? "") ? cur.format : "أخرى"} onChange={(e) => patch({ format: e.target.value === "أخرى" ? "" : e.target.value })} disabled={readOnly}>
                  {MATCH_FORMATS.map((f) => (
                    <option key={f}>{f}</option>
                  ))}
                </select>
              </div>
              <div className="ds-field">
                <label htmlFor="fFormat2">صيغة مخصصة</label>
                <input id="fFormat2" value={cur.format ?? ""} onChange={field("format")} placeholder="مثال: 3 ضد 3 + حارس" readOnly={readOnly} />
              </div>
            </div>
          ) : (
            <div className="ds-row">
              <div className="ds-field">
                <label htmlFor="fCode">رمز التمرين</label>
                <input id="fCode" className="en" dir="ltr" value={cur.code} onChange={field("code")} placeholder="PAS-01" readOnly={readOnly} />
              </div>
              <div className="ds-field">
                <label htmlFor="fCat">المحور</label>
                <select id="fCat" value={cur.cat} onChange={field("cat")} disabled={readOnly}>
                  {SHEET_CATEGORIES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </div>
            </div>
          )}
          <div className="ds-row3">
            <div className="ds-field">
              <label htmlFor="fAge">الفئة</label>
              <select id="fAge" value={cur.age} onChange={field("age")} disabled={readOnly}>
                {SHEET_AGES.map((a) => (
                  <option key={a}>{a}</option>
                ))}
              </select>
            </div>
            <div className="ds-field">
              <label htmlFor="fDur">المدة (د)</label>
              <input id="fDur" className="en" dir="ltr" type="number" inputMode="numeric" value={cur.dur} onChange={field("dur")} placeholder="12" readOnly={readOnly} />
            </div>
            <div className="ds-field">
              <label htmlFor="fPlayers">اللاعبون</label>
              <input id="fPlayers" className="en" dir="ltr" value={cur.players} onChange={field("players")} placeholder="6–8" readOnly={readOnly} />
            </div>
          </div>
          <div className="ds-row">
            <div className="ds-field">
              <label htmlFor="fArea">المساحة (م)</label>
              <input id="fArea" className="en" dir="ltr" value={cur.area} onChange={field("area")} placeholder="15 × 10" readOnly={readOnly} />
            </div>
            <div className="ds-field">
              <label htmlFor="fInt">الشدة</label>
              <select id="fInt" value={cur.intensity} onChange={field("intensity")} disabled={readOnly}>
                {SHEET_INTENSITY.map((a) => (
                  <option key={a}>{a}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="ds-field">
            <label htmlFor="fPhys">الهدف البدني الرئيسي (اختياري)</label>
            <select id="fPhys" value={curPhys.phys} onChange={(e) => setPhys(e.target.value)} disabled={readOnly}>
              <option value="">— اختر —</option>
              <optgroup label="المهارات الحركية الأساسية">
                {PHYSICAL.filter((x) => x.family === "fms").map((x) => (
                  <option key={x.key} value={x.key}>
                    {x.label}
                  </option>
                ))}
              </optgroup>
              <optgroup label="الصفات البدنية">
                {PHYSICAL.filter((x) => x.family === "quality").map((x) => (
                  <option key={x.key} value={x.key}>
                    {x.label}
                  </option>
                ))}
              </optgroup>
            </select>
            {curPhys.phys && <div className="hint">{PHYSICAL.find((x) => x.key === curPhys.phys)?.hint}</div>}
          </div>
          <div className="ds-field">
            <label>أهداف بدنية ثانوية (اختياري)</label>
            <div className="ds-chips">
              {PHYSICAL.filter((x) => x.key !== curPhys.phys).map((x) => (
                <button key={x.key} type="button" className={clsx("ds-chip", curPhys.phys2.includes(x.key) && "on")} aria-pressed={curPhys.phys2.includes(x.key)} onClick={() => togglePhys2(x.key)} disabled={readOnly} title={x.hint}>
                  {x.label}
                </button>
              ))}
            </div>
            <div className="hint">
              التصنيف من «المختبر الحركي» في المصادر —{" "}
              <a href="/resources/movement-lab" target="_blank" rel="noreferrer">
                افتحه للمراجعة
              </a>
            </div>
          </div>
          {kind === "drill" && (
            <div className="ds-field">
              <label htmlFor="fDate">التاريخ</label>
              <input id="fDate" className="en" dir="ltr" type="date" value={date} onChange={(e) => (setDate(e.target.value), setDirty(true))} readOnly={readOnly} />
            </div>
          )}

          <h2>رسم التمرين</h2>
          <label
            className={clsx("ds-drop", over && "over")}
            onDragEnter={(e) => (e.preventDefault(), setOver(true))}
            onDragOver={(e) => (e.preventDefault(), setOver(true))}
            onDragLeave={(e) => (e.preventDefault(), setOver(false))}
            onDrop={onDrop}
          >
            <input ref={fileRef} type="file" accept="image/*" onChange={(e) => setImage(e.target.files?.[0])} disabled={readOnly} />
            {uploading ? (
              <strong>جارٍ رفع الصورة…</strong>
            ) : (
              <>
                <strong>اسحب الصورة هنا</strong> أو اضغط للاختيار
                <br />
                <span style={{ fontSize: 12 }}>PNG · JPG · صورة من TacticalPad أو من الجوال</span>
              </>
            )}
            {cur.img && (
              // eslint-disable-next-line @next/next/no-img-element
              <img className="thumb" src={cur.img} alt="" />
            )}
          </label>
          {!readOnly && (
            <div className="ds-imgtools">
              <button type="button" className="ds-btn" onClick={() => setPickOpen("drill")} disabled={uploading}>
                <PenTool size={14} /> اختر من رسوماتي
              </button>
              {cur.drill_id && (
                <>
                  <button type="button" className="ds-btn" onClick={refreshFromDrawing} disabled={uploading} title="إعادة توليد الصورة من آخر نسخة من الرسم">
                    <RefreshCw size={14} /> تحديث من الرسم
                  </button>
                  <a className="ds-btn" href={`/drills/${cur.drill_id}`} target="_blank" rel="noreferrer">
                    تعديل الرسم
                  </a>
                </>
              )}
              {cur.img && (
                <button type="button" className="ds-btn" onClick={() => patch({ img: "", drill_id: null })}>
                  حذف الصورة
                </button>
              )}
            </div>
          )}

          <h2>المحتوى</h2>
          {curIsMatch ? (
            <>
              <div className="ds-field">
                <label htmlFor="fObj">الهدف من المباراة</label>
                <textarea id="fObj" value={cur.obj} onChange={field("obj")} placeholder={"تطبيق التمرير تحت ضغط\nاتخاذ القرار بسرعة"} readOnly={readOnly} />
                <div className="hint">كل سطر = نقطة</div>
              </div>
              <div className="ds-field">
                <label htmlFor="fPts">شروط المباراة</label>
                <textarea id="fPts" value={cur.pts} onChange={field("pts")} placeholder={"الهدف يُحتسب بعد 3 تمريرات\nلمستان كحد أقصى\nبدون حارس"} readOnly={readOnly} />
                <div className="hint">القيود اللي توجّه اللعب نحو الهدف (CLA)</div>
              </div>
              <div className="ds-field">
                <label htmlFor="fDesc">ملاحظات للمدرب</label>
                <textarea id="fDesc" value={cur.desc} onChange={field("desc")} placeholder={"وش يراقب المدرب؟ متى يوقف اللعب؟ وش يسأل اللاعبين؟"} readOnly={readOnly} />
              </div>
              <div className="ds-field">
                <label htmlFor="fEq">الأدوات</label>
                <textarea id="fEq" value={cur.eq} onChange={field("eq")} placeholder={"مرميان صغيران\nصدريات لونين\n4 أقماع"} readOnly={readOnly} />
              </div>
              <div className="ds-field">
                <label htmlFor="fProg">التدرّج والتعديلات (اختياري)</label>
                <textarea id="fProg" value={cur.prog} onChange={field("prog")} placeholder={"أسهل: مساحة أكبر\nأصعب: لمسة واحدة"} readOnly={readOnly} />
              </div>
            </>
          ) : (
            <>
              <div className="ds-field">
                <label htmlFor="fDesc">شرح التمرين (التنظيم وسير التمرين)</label>
                <textarea id="fDesc" value={cur.desc} onChange={field("desc")} placeholder="يقف اللاعبون في ثلاثة أزواج بمسافة 10 م..." readOnly={readOnly} />
              </div>
              <div className="ds-field">
                <label htmlFor="fObj">الأهداف</label>
                <textarea id="fObj" value={cur.obj} onChange={field("obj")} placeholder="كل هدف في سطر" readOnly={readOnly} />
                <div className="hint">كل سطر = نقطة</div>
              </div>
              <div className="ds-field">
                <label htmlFor="fEq">الأدوات</label>
                <textarea id="fEq" value={cur.eq} onChange={field("eq")} placeholder={"6 أقماع\n3 كرات"} readOnly={readOnly} />
              </div>
              <div className="ds-field">
                <label htmlFor="fPts">النقاط الفنية</label>
                <textarea id="fPts" value={cur.pts} onChange={field("pts")} placeholder={"زاوية القدم عند الاستقبال\nرفع الرأس قبل التمرير"} readOnly={readOnly} />
              </div>
              <div className="ds-field">
                <label htmlFor="fProg">التدرّج والتعديلات (اختياري)</label>
                <textarea id="fProg" value={cur.prog} onChange={field("prog")} placeholder={"أسهل: ...\nأصعب: ..."} readOnly={readOnly} />
              </div>
            </>
          )}

          <h2>التوقيع</h2>
          <div className="ds-field">
            <label>المدرب</label>
            <input value={coach} readOnly />
            <div className="hint">يُؤخذ من حسابك تلقائياً</div>
          </div>

          <div className="actions">
            {!readOnly && (
              <button type="button" className="ds-btn" onClick={save} disabled={saving}>
                <Save size={16} /> {saving ? "جارٍ الحفظ…" : !id && me.canApprove ? "حفظ في المكتبة" : "حفظ الورقة"}
              </button>
            )}
            {!readOnly && !me.canApprove && (
              <button type="button" className="ds-btn gold" onClick={submit} disabled={saving || status === "pending"}>
                <Send size={16} /> {status === "pending" ? "أُرسلت للاعتماد" : "حفظ وإرسال للاعتماد"}
              </button>
            )}
            {canApproveNow && (
              <button type="button" className="ds-btn gold" onClick={approve} disabled={saving}>
                <BadgeCheck size={16} /> اعتماد وإضافة للمكتبة
              </button>
            )}
            {me.canApprove && id && status === "pending" && (
              <button type="button" className="ds-btn sub" onClick={() => setReturnOpen(true)}>
                <Undo2 size={16} /> إرجاع للتعديل بملاحظة
              </button>
            )}
            <button type="button" className="ds-btn ice" onClick={exportPdf}>
              <Printer size={16} /> تصدير PDF (A4)
            </button>
            {!readOnly && !id && (
              <button type="button" className="ds-btn sub" onClick={reset}>
                مسح الكل
              </button>
            )}
            {id && ((isAuthor && status !== "approved") || me.isOwner) && (
              <button type="button" className="ds-btn danger" onClick={remove}>
                <Trash2 size={16} /> حذف الورقة
              </button>
            )}
          </div>
        </aside>
        )}

        <main className="ds-preview-wrap" ref={wrapRef} style={{ ["--ds-scale" as string]: scale }}>
          {pages.map((p, i) => (
            <div key={i} id={`ds-page-${i}`} className="ds-page-scale">
              {p}
            </div>
          ))}
        </main>
      </div>

      {/* off-screen host: a drawing is rendered here as SVG, then rasterised into the diagram */}
      <div ref={renderRef} aria-hidden style={{ position: "fixed", left: -20000, top: 0, width: 1400, pointerEvents: "none" }}>
        {rendering && <BoardStatic board={rendering.board} className="w-full h-auto" />}
      </div>

      <DrawingPicker open={!!pickOpen} onClose={() => setPickOpen(false)} onPick={useDrawing} />

      <Modal open={returnOpen} onClose={() => setReturnOpen(false)} title="إرجاع الورقة للتعديل">
        <ReturnForm onClose={() => setReturnOpen(false)} onSend={sendBack} />
      </Modal>

      {toast && (
        <div role="status" className={clsx("fixed z-[80] left-1/2 -translate-x-1/2 top-[calc(64px+env(safe-area-inset-top))] rounded-full px-4 py-2 text-[13px] font-bold shadow-[var(--shadow-pop)] fade-up whitespace-nowrap", toast.tone === "err" ? "bg-error text-white" : "bg-ice text-navy-900")}>
          {toast.text}
        </div>
      )}
    </div>
  );
}

/* ---------- A4 pages ---------- */

function Head({ kicker, title, code, label = "DRILL SHEET" }: { kicker: string; title: string; code?: string; label?: string }) {
  return (
    <>
      <header className="ds-sheet-head">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/strike-logo-light.svg" alt="STRIKE" />
        <div className="t">
          <p className="kicker">{kicker}</p>
          <h1>{title}</h1>
        </div>
        <div className="code">
          <span>{code || "—"}</span>
          <small>{label}</small>
        </div>
      </header>
      <div className="ds-accent" />
    </>
  );
}

function Foot({ coach }: { coach: string }) {
  return (
    <footer className="ds-sheet-foot">
      <span className="en">STRIKE SPORTS EDUCATION</span>
      <span className="phil" />
      <span className="coach">
        المدرب: <span>{coach || "—"}</span>
      </span>
    </footer>
  );
}

/** the physical goal line of a printed sheet — only when the coach set one */
function PhysLine({ d }: { d: SheetDrill }) {
  const { phys, phys2 } = cleanPhysical(d.phys, d.phys2);
  if (!phys && !phys2.length) return null;
  return (
    <div className="ds-phys">
      <span>الهدف البدني</span>
      <b>{physicalLine(phys, [])}</b>
      {phys2.length > 0 && <em>+ {physicalLine("", phys2)}</em>}
    </div>
  );
}

function List({ text, cls }: { text: string; cls?: string }) {
  const L = lines(text);
  return (
    <ul className={cls}>
      {L.length ? L.map((s, i) => <li key={i}>{s}</li>) : <li className="none">—</li>}
    </ul>
  );
}

export function DrillPage({ d, date, coach, kicker }: { d: SheetDrill; date: string; coach: string; kicker: string }) {
  return (
    <article className="ds-sheet">
      <Head kicker={kicker} title={d.title || "اسم التمرين"} code={d.code} />
      <div className="ds-sheet-body">
        <div className="ds-meta">
          <div>
            <b>{d.dur || "—"}</b>
            <span>دقيقة</span>
          </div>
          <div>
            <b>{d.players || "—"}</b>
            <span>لاعب</span>
          </div>
          <div>
            <b>{d.area || "—"}</b>
            <span>متر</span>
          </div>
          <div>
            <b className="ar">{d.intensity}</b>
            <span>الشدة</span>
          </div>
          <div>
            <b>{fmtDate(date)}</b>
            <span>التاريخ</span>
          </div>
        </div>
        <PhysLine d={d} />

        <div className="ds-diagram">
          {d.img ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={d.img} alt="رسم التمرين" />
          ) : (
            <div className="empty">
              <svg width="40" height="32" viewBox="0 0 40 32" fill="none" stroke="#1C2D5A" strokeWidth="1.8">
                <rect x="1" y="1" width="38" height="30" rx="2" />
                <path d="M1 22l10-9 8 7 6-5 14 12" />
                <circle cx="29" cy="9" r="3" />
              </svg>
              ارفع رسم التمرين
            </div>
          )}
        </div>

        <section className="ds-sec">
          <h3>شرح التمرين</h3>
          <p className={clsx(!d.desc && "none")}>{d.desc || "—"}</p>
        </section>

        <div className="ds-cols">
          <div>
            <section className="ds-sec">
              <h3>الأهداف</h3>
              <List text={d.obj} />
            </section>
            <section className="ds-sec pts" style={{ marginTop: "4mm" }}>
              <h3 className="gold">النقاط الفنية</h3>
              <List text={d.pts} />
            </section>
          </div>
          <div>
            <section className="ds-sec">
              <h3>الأدوات</h3>
              <List text={d.eq} />
            </section>
            {lines(d.prog).length > 0 && (
              <section className="ds-sec" style={{ marginTop: "4mm" }}>
                <h3>التدرّج والتعديلات</h3>
                <List text={d.prog} />
              </section>
            )}
          </div>
        </div>
      </div>
      <Foot coach={coach} />
    </article>
  );
}

export function CoverPage({ title, date, age, coach, drills, layout }: { title: string; date: string; age: string; coach: string; drills: SheetDrill[]; layout?: string | null }) {
  const total = totalMinutes(drills);
  const withImg = drills.filter((d) => d.img).slice(0, 6);
  const nDrills = drills.filter((d) => !isMatch(d)).length;
  const nMatches = drills.length - nDrills;
  return (
    <article className="ds-sheet">
      <Head kicker={`حصة تدريبية · فئة ${age}`} title={title || "اسم الحصة"} code={`${nDrills} DRILLS${nMatches ? ` + ${nMatches} MATCH` : ""}`} />
      <div className="ds-sheet-body">
        <div className="ds-meta">
          <div>
            <b>{nMatches ? `${nDrills}+${nMatches}` : nDrills}</b>
            <span>{nMatches ? "تمرين + مباراة" : "تمرين"}</span>
          </div>
          <div>
            <b>{total || "—"}</b>
            <span>دقيقة إجمالي</span>
          </div>
          <div>
            <b>{age}</b>
            <span>الفئة</span>
          </div>
          <div>
            <b className="ar">{coach || "—"}</b>
            <span>المدرب</span>
          </div>
          <div>
            <b>{fmtDate(date)}</b>
            <span>التاريخ</span>
          </div>
        </div>

        <section className="ds-sec">
          <h3>خطة الحصة</h3>
          <table className="ds-plan">
            <thead>
              <tr>
                <th>#</th>
                <th>التمرين</th>
                <th>المحور</th>
                <th>الشدة</th>
                <th>المدة</th>
              </tr>
            </thead>
            <tbody>
              {drills.map((d, i) => (
                <tr key={d.id}>
                  <td className="n">{i + 1}</td>
                  <td>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "1.5mm" }}>
                      {isMatch(d) && <Trophy size={13} style={{ color: "var(--ds-gold)", flex: "0 0 auto" }} />}
                      <strong>{isMatch(d) ? `${d.title || "مباراة"}${d.format ? ` ${d.format}` : ""}` : d.title || "تمرين بدون اسم"}</strong>
                    </span>
                    {d.code && (
                      <span className="num" style={{ color: "var(--ds-ink-2)", fontSize: "10pt", marginInlineStart: "2mm" }}>
                        {d.code}
                      </span>
                    )}
                  </td>
                  <td>{isMatch(d) ? "مباراة" : d.cat}</td>
                  <td>{d.intensity}</td>
                  <td className="num">{d.dur ? `${d.dur} د` : "—"}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={4}>الإجمالي</td>
                <td className="num">{total ? `${total} د` : "—"}</td>
              </tr>
            </tfoot>
          </table>
        </section>

        {withImg.length > 0 && (
          <section className="ds-sec">
            <h3>نظرة سريعة</h3>
            <div className={clsx("ds-plan-thumbs", layout && "row")} style={layout ? { gridTemplateColumns: `repeat(${Math.max(3, withImg.length)}, 1fr)` } : undefined}>
              {withImg.map((d) => (
                <div key={d.id}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={d.img} alt="" />
                  <span className="lbl">
                    <span className="num">{drills.indexOf(d) + 1}</span> · {d.title || "تمرين"}
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* the pitch setup takes whatever is left of the page */}
        {layout && (
          <section className="ds-sec ds-layout-sec">
            <h3 className="gold">ترتيب الملعب</h3>
            <div className="ds-diagram ds-layout">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={layout} alt="ترتيب الملعب" />
            </div>
          </section>
        )}
      </div>
      <Foot coach={coach} />
    </article>
  );
}

/** a match inside a session: format, goal, conditions (constraints), coach notes */
export function MatchPage({ d, date, coach, kicker }: { d: SheetDrill; date: string; coach: string; kicker: string }) {
  return (
    <article className="ds-sheet">
      <Head kicker={kicker} title={`${d.title || "مباراة"}${d.format ? ` — ${d.format}` : ""}`} code={d.format || "MATCH"} label="MATCH" />
      <div className="ds-sheet-body">
        <div className="ds-meta">
          <div>
            <b>{d.dur || "—"}</b>
            <span>دقيقة</span>
          </div>
          <div>
            <b>{d.players || "—"}</b>
            <span>لاعب</span>
          </div>
          <div>
            <b>{d.area || "—"}</b>
            <span>متر</span>
          </div>
          <div>
            <b className="ar">{d.intensity}</b>
            <span>الشدة</span>
          </div>
          <div>
            <b>{fmtDate(date)}</b>
            <span>التاريخ</span>
          </div>
        </div>
        <PhysLine d={d} />

        {d.img ? (
          <div className="ds-diagram">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={d.img} alt="رسم المباراة" />
          </div>
        ) : (
          <div className="ds-match-hero">
            <span className="fmt num">{d.format || "مباراة"}</span>
            <span className="sub">{d.players ? `${d.players} لاعب` : ""}{d.players && d.area ? " · " : ""}{d.area ? `${d.area} م` : ""}</span>
          </div>
        )}

        <div className="ds-cols">
          <div>
            <section className="ds-sec">
              <h3>الهدف من المباراة</h3>
              <List text={d.obj} />
            </section>
            <section className="ds-sec pts" style={{ marginTop: "4mm" }}>
              <h3 className="gold">شروط المباراة</h3>
              <List text={d.pts} />
            </section>
          </div>
          <div>
            <section className="ds-sec">
              <h3>الأدوات</h3>
              <List text={d.eq} />
            </section>
            {lines(d.prog).length > 0 && (
              <section className="ds-sec" style={{ marginTop: "4mm" }}>
                <h3>التدرّج والتعديلات</h3>
                <List text={d.prog} />
              </section>
            )}
          </div>
        </div>

        <section className="ds-sec ds-notes">
          <h3>ملاحظات للمدرب</h3>
          <p className={clsx(!d.desc && "none")}>{d.desc || "—"}</p>
        </section>
      </div>
      <Foot coach={coach} />
    </article>
  );
}

/* ---------- choose a drawing from the studio ---------- */

function DrawingPicker({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (d: Drawing) => void }) {
  const supabase = useMemo(() => createClient(), []);
  const [list, setList] = useState<Drawing[] | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    if (!open) return;
    let alive = true;
    supabase
      .from("drills")
      .select("id, title, board, updated_at")
      .order("updated_at", { ascending: false })
      .limit(200)
      .then(({ data }) => alive && setList((data ?? []) as Drawing[]));
    return () => {
      alive = false;
      setList(null);
    };
  }, [open, supabase]);
  const shown = (list ?? []).filter((d) => !q.trim() || d.title.includes(q.trim()));
  return (
    <Modal open={open} onClose={onClose} title="اختر رسماً من لوحة الرسم" wide>
      <div className="grid gap-3">
        <input className="field" placeholder="بحث باسم الرسم" value={q} onChange={(e) => setQ(e.target.value)} />
        {list === null ? (
          <div className="text-ink-2 text-sm py-6 text-center">جارٍ التحميل…</div>
        ) : shown.length === 0 ? (
          <div className="text-center py-8">
            <div className="text-navy font-extrabold">ما في رسومات بعد</div>
            <p className="text-ink-2 text-sm mt-1">ارسم تمريناً أولاً من «رسم تمرين»، ثم اختره من هنا.</p>
            <a href="/drills/new" className="btn-primary h-10 px-4 mt-3 inline-flex" target="_blank" rel="noreferrer">
              <PenTool size={16} /> رسم تمرين
            </a>
          </div>
        ) : (
          <div className="grid gap-3 grid-cols-2 sm:grid-cols-3 max-h-[60vh] overflow-auto p-0.5">
            {shown.map((d) => (
              <button key={d.id} type="button" onClick={() => onPick(d)} className="card overflow-hidden text-start hover:border-ice transition">
                <div className="aspect-[16/11] bg-navy-900">
                  <BoardStatic board={parseBoard(d.board)} className="w-full h-full" title={d.title} />
                </div>
                <div className="p-2 text-[13px] font-bold text-navy truncate">{d.title || "بدون اسم"}</div>
              </button>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

function ReturnForm({ onClose, onSend }: { onClose: () => void; onSend: (note: string) => void }) {
  const [note, setNote] = useState("");
  return (
    <div className="grid gap-3">
      <label className="grid gap-1.5">
        <span className="text-sm font-bold text-navy">ملاحظة للمدرب</span>
        <textarea className="field min-h-28" value={note} onChange={(e) => setNote(e.target.value)} placeholder="وش يحتاج يتعدل عشان تدخل المكتبة؟" />
      </label>
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-outline" onClick={onClose}>
          إلغاء
        </button>
        <button type="button" className="btn-primary" onClick={() => onSend(note.trim())} disabled={!note.trim()}>
          <Undo2 size={16} /> إرجاع
        </button>
      </div>
    </div>
  );
}

/** downscale to ≤1600px JPEG so pages stay light */
function shrink(file: File): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const im = new Image();
    im.onload = () => {
      const sc = Math.min(1, DIAGRAM_MAX / Math.max(im.width, im.height));
      const c = document.createElement("canvas");
      c.width = Math.round(im.width * sc);
      c.height = Math.round(im.height * sc);
      const ctx = c.getContext("2d");
      if (!ctx) return reject(new Error("canvas"));
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(im, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      c.toBlob((b) => (b ? resolve(b) : reject(new Error("blob"))), "image/jpeg", 0.9);
    };
    im.onerror = reject;
    im.src = url;
  });
}
