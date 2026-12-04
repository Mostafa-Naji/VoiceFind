"use client";

import { ChangeEvent, ReactNode, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";

import { searchNotes } from "./lib/search-notes.ts";
import VoicePlayer from "./audio-player";
import DeleteChatDialog from "./delete-chat-dialog";
import WorkflowSteps from "./workflow-steps";
import type { WorkflowStep } from "./workflow-steps";
import type { Chat } from "./lib/voice-data.ts";
import { fingerprintKey, formatAudioTime } from "./lib/voice-data.ts";
import { acknowledgeCleanup, cleanupJobs, getVoiceBlob, removeStoredChat, saveIndexNotes, storedChats } from "./lib/chat-storage.ts";
import type { DeletionProgress } from "./lib/chat-storage.ts";
import { cloudRequest, CloudRequestError } from "./lib/cloud-client.ts";
import { importChatArchive } from "./lib/import-chat.ts";
import { indexChat } from "./lib/index-chat.ts";
import type { CloudResult } from "./lib/index-chat.ts";

type ImportState = {
  stage: "idle" | "reading" | "done" | "error";
  message: string;
};

type IndexFeedback = {
  chatId?: string;
  kind: "done" | "warning" | "error";
  title: string;
  message: string;
};

type Language = "ar" | "en";

const INITIAL_RESULT_LIMIT = 20;
const SELECTED_CHAT_STORAGE = "voicefind-selected-chat";
const CLOUD_KEY_STORAGE = "voicefind-assembly-key";
const CLOUD_JOB_STORAGE = "voicefind-cloud-job";
const CLOUD_PAUSED_STORAGE = "voicefind-cloud-paused";
const LANGUAGE_STORAGE = "voicefind-language";
const LANGUAGE_DEFAULT_VERSION_STORAGE = "voicefind-language-default-english-v1";
const ADMIN_COPY_STORAGE = "voicefind-admin-copy-v1";

const UI_COPY = {
  ar: {
    dir: "rtl",
    languageToggle: "English",
    languageAria: "تحويل الواجهة إلى الإنجليزية",
    fileInput: "ملف محادثة واتساب",
    brandTitle: "وين الفويس؟",
    brandSubtitle: "بحث ذكي داخل الصوت",
    appSubtitle: "محادثاتك، بصوتها الأصلي",
    closeMenu: "إغلاق القائمة",
    openChats: "فتح المحادثات",
    close: "إغلاق",
    loadingChats: "تحميل محادثاتك…",
    importing: "جاري الاستيراد…",
    importChat: "استيراد محادثة",
    taskBusy: "أكمل المرحلة الحالية أو أوقفها مؤقتاً",
    supportsLargeZip: "يدعم ZIP أكبر من 1 GB",
    exportHelp: "دليل الاستخدام",
    myChats: "محادثاتي",
    indexedCount: (ready: number, total: number) => `${ready} من ${total} فويس مفهرس`,
    currentChatLabel: "البحث داخل محادثة",
    cloudTitle: "إعدادات مفتاح الفهرسة",
    cloudSaved: "المفتاح محفوظ",
    cloudEnable: "تفعيل السحابة",
    deleteChat: "حذف المحادثة",
    deletionBanner: (removed: number, total: number) => `الحذف غير مكتمل: حُذف ${removed} من ${total} ملف وسجله. الباقي محفوظ.`,
    continueDelete: "متابعة الحذف",
    retryImport: "اختيار الملف وإعادة المحاولة",
    backToSavedChat: "العودة إلى المحادثة المحفوظة",
    backToImport: "العودة للاستيراد",
    readySearch: "جاهز للبحث",
    inCloud: "بالسحابة",
    waitingUpload: "بانتظار الرفع",
    needsFollowup: "يحتاج متابعة",
    cloudLeaveReady: "اكتمل إرسال الفويسات. السحابة تعالجها، وعند العودة نجلب النتائج الجديدة.",
    keepOpenForUpload: "أبقِ التطبيق مفتوحاً حتى يكتمل الإرسال.",
    pause: "إيقاف مؤقت",
    indexAllButton: (hasStarted: boolean, pending: number) => `${hasStarted ? "متابعة" : "فهرسة"} الكل (${pending})`,
    enableCloudIndexing: "فهرسة الفويسات عبر AssemblyAI",
    startTitle: "ابدأ بمحادثتك",
    askVoices: "اسأل فويساتك",
    searchHeading: "شو الكلمة اللي عم تدوّر عليها؟",
    searchIntro: (name: string) => <>اكتب أي كلمة سمعتها، ونطلع لك الفويس ومكانها داخل محادثة <strong>{name}</strong> فقط.</>,
    searchAria: "البحث داخل المحادثة",
    searchPlaceholder: "اكتب كلمة من محادثتك…",
    clearSearch: "مسح البحث",
    searchAction: "ابحث",
    retention: "تُحفظ نسخة محلية. الفهرسة ترسل التسجيلات إلى AssemblyAI.",
    indexingElsewhere: (name?: string) => `الفهرسة مستمرة في «${name ?? ""}». يمكنك البحث في هذه المحادثة الآن.`,
    showProgress: "عرض التقدم",
    cleanupSummary: (count: number) => `تنظيف سحابي مؤجل: ${count} مهمة — لا يمنع البحث`,
    cleanupDetail: "الحذف المحلي مكتمل، وجاري تنظيف النسخ السحابية.",
    resultsTitle: (query: string) => query ? `نتائج «${query}»` : "كل الفويسات المفهرسة",
    withinChat: (name: string) => <>ضمن <strong>{name}</strong> فقط</>,
    resultUnit: "نتيجة",
    indexedUnit: "مفهرس",
    voiceUnit: "فويس",
    match: "تطابق",
    unclearVoice: "لم يُكتشف كلام واضح في هذا الفويس. يمكنك الاستماع إليه.",
    openVoiceAria: (fileName: string) => `تشغيل وخيارات الصوت ${fileName}`,
    listen: "استمع",
    localAudio: "الصوت الأصلي على جهازك",
    playSpeedShare: "تشغيل · سرعة · مشاركة",
    loadMore: (count: number) => `عرض المزيد (${count})`,
    emptyFound: "ما لقينا هالكلمة",
    emptyWaiting: "ننتظر أول نتيجة",
    emptyNoIndex: "ما في فويسات مفهرسة بعد",
    emptyFoundText: (name: string) => `جرّب كلمة ثانية داخل محادثة ${name}.`,
    emptyWaitingText: "أول فويس يكتمل سيظهر هنا مباشرةً، ويمكنك البحث فيه قبل اكتمال بقية الفويسات.",
    emptyNoIndexText: "ابدأ الفهرسة لتقدر تبحث.",
    showAllVoices: "عرض كل الفويسات",
    footer: "ملف ZIP بيبقى على جهازك. إرسال الفويسات إلى AssemblyAI بيصير عند تفعيل الفهرسة.",
    cloudSetupAria: "إعداد الفهرسة السحابية",
    cloudSetupTitle: "فعّل الفهرسة بالخلفية",
    cloudSetupText: "أدخل مفتاح AssemblyAI الخاص بك. تُرسل التسجيلات إلى المنطقة الأوروبية لتفريغ الكلام العربي، وقد تُحتسب رسوم على حسابك.",
    createFreeKey: "فتح لوحة AssemblyAI",
    opensAssembly: "يفتح موقع AssemblyAI في صفحة جديدة",
    pasteApiKey: "2. الصق API Key",
    checkingKey: "نتحقق من المفتاح…",
    saveEnableCloud: "حفظ وتفعيل السحابة",
    removeKey: "إزالة المفتاح من هذا الجهاز",
    keyPrivacy: "يُحفظ المفتاح لجلسة التبويب الحالية ويمرّ عبر خادم التطبيق إلى AssemblyAI عند الفهرسة.",
    guideAria: "دليل الاستخدام",
    guideTitle: "من محادثة واتساب للفويس المطلوب",
    inlineGuideTitle: "كيف تُصدّر المحادثة من واتساب؟",
    iphoneLabel: "على iPhone",
    iphoneSteps: "افتح المحادثة ← اضغط اسم الشخص أو المجموعة ← تصدير الدردشة ← إرفاق الوسائط ← حفظ في الملفات.",
    androidLabel: "على Android",
    androidSteps: "افتح المحادثة ← ⋮ ← المزيد ← تصدير الدردشة ← تضمين الوسائط ← احفظ ملف ZIP.",
    exportTip: "اختر إرفاق الوسائط حتى تظهر الفويسات داخل التطبيق.",
    guide1Title: "صدّر الدردشة مع الوسائط",
    guide1Text: "على آيفون اضغط اسم المحادثة. على أندرويد افتح ⋮ ثم «المزيد». اختر «تصدير الدردشة» ثم «إرفاق الوسائط».",
    guide2Title: "احفظ ملف ZIP وافتحه هون",
    guide2Text: "من «استيراد محادثة»، اختر الملف من جهازك. الأرشيف بيبقى عندك.",
    guide3Title: "فعّل البحث داخل الصوت",
    guide4Title: "اكتب كلمة واضغط تشغيل",
    guide4Text: "بس يجهز أول فويس، اكتب كلمة بتتذكّرها واضغط تشغيل على النتيجة.",
    guide3Text: "اضغط زر الفهرسة وأدخل مفتاح AssemblyAI الخاص بك. هالخطوة بترسل التسجيلات للتفريغ وقد تستهلك رصيدك.",
    chooseZip: "اختيار ملف ZIP",
    workflowSave: "حفظ المحادثة",
    workflowIndex: "الفهرسة",
    workflowSearch: "البحث",
    savedDetail: (count: number) => `المحادثة و${count} فويس محفوظة على جهازك.`,
    indexDetail: (ready: number, total: number) => `المفهرس ${ready} من ${total}. نرسل الفويسات المتبقية فقط، وتظهر النتائج فور اكتمالها.`,
    indexNeedsKey: "لفهرسة التسجيلات وإرسالها إلى AssemblyAI، فعّل مفتاحك.",
    searchDetail: (ready: number) => `${ready} فويس جاهز الآن للبحث والاستماع. النصوص والأصوات تبقى محفوظة حتى تحذفها.`,
  },
  en: {
    dir: "ltr",
    languageToggle: "العربية",
    languageAria: "Switch interface to Arabic",
    fileInput: "WhatsApp chat ZIP file",
    brandTitle: "Where's the Voice?",
    brandSubtitle: "Smart voice search",
    appSubtitle: "Your chats, with the original audio",
    closeMenu: "Close menu",
    openChats: "Open chats",
    close: "Close",
    loadingChats: "Loading chats…",
    importing: "Importing…",
    importChat: "Import chat",
    taskBusy: "Finish or pause the current stage first",
    supportsLargeZip: "Supports ZIP files over 1 GB",
    exportHelp: "How to use VoiceFind",
    myChats: "My chats",
    indexedCount: (ready: number, total: number) => `${ready} of ${total} voice notes indexed`,
    currentChatLabel: "Searching inside chat",
    cloudTitle: "Indexing key settings",
    cloudSaved: "Key saved",
    cloudEnable: "Enable cloud",
    deleteChat: "Delete chat",
    deletionBanner: (removed: number, total: number) => `Deletion is not complete: ${removed} of ${total} files and records were deleted. The rest is still saved.`,
    continueDelete: "Continue delete",
    retryImport: "Choose file and retry",
    backToSavedChat: "Back to saved chat",
    backToImport: "Back to import",
    readySearch: "Ready to search",
    inCloud: "In cloud",
    waitingUpload: "Waiting to upload",
    needsFollowup: "Needs follow-up",
    cloudLeaveReady: "Voice uploads are complete. The cloud is processing them, and results are fetched when you return.",
    keepOpenForUpload: "Keep the app open until upload finishes.",
    pause: "Pause",
    indexAllButton: (hasStarted: boolean, pending: number) => `${hasStarted ? "Continue" : "Index"} all (${pending})`,
    enableCloudIndexing: "Index voice notes with AssemblyAI",
    startTitle: "Start with your chat",
    askVoices: "Ask your voice notes",
    searchHeading: "What word are you looking for?",
    searchIntro: (name: string) => <>Type any word you heard, and we will show the voice note and its place inside <strong>{name}</strong> only.</>,
    searchAria: "Search inside chat",
    searchPlaceholder: "Type a word from your chat…",
    clearSearch: "Clear search",
    searchAction: "Search",
    retention: "Saved locally. Indexing sends recordings to AssemblyAI.",
    indexingElsewhere: (name?: string) => `Indexing is still running in "${name ?? ""}". You can search this chat now.`,
    showProgress: "Show progress",
    cleanupSummary: (count: number) => `Cloud cleanup pending: ${count} jobs — search still works`,
    cleanupDetail: "Local deletion is complete; cleaning up cloud copies.",
    resultsTitle: (query: string) => query ? `Results for "${query}"` : "All indexed voice notes",
    withinChat: (name: string) => <>Inside <strong>{name}</strong> only</>,
    resultUnit: "results",
    indexedUnit: "indexed",
    voiceUnit: "voices",
    match: "Match",
    unclearVoice: "No clear speech was detected in this voice note. You can still listen to it.",
    openVoiceAria: (fileName: string) => `Play and audio options for ${fileName}`,
    listen: "Listen",
    localAudio: "Original audio on your device",
    playSpeedShare: "Play · speed · share",
    loadMore: (count: number) => `Show more (${count})`,
    emptyFound: "No match found",
    emptyWaiting: "Waiting for the first result",
    emptyNoIndex: "No indexed voice notes yet",
    emptyFoundText: (name: string) => `Try another word inside ${name}.`,
    emptyWaitingText: "The first completed voice note will appear here immediately, so you can search before the rest finish.",
    emptyNoIndexText: "Start indexing to search.",
    showAllVoices: "Show all voice notes",
    footer: "Your ZIP stays on your device. Indexing sends recordings to AssemblyAI.",
    cloudSetupAria: "Cloud indexing setup",
    cloudSetupTitle: "Enable background indexing",
    cloudSetupText: "Use your own AssemblyAI key. Indexing sends audio to the EU region for Arabic transcription and may incur charges.",
    createFreeKey: "Open AssemblyAI dashboard",
    opensAssembly: "Opens AssemblyAI in a new page",
    pasteApiKey: "2. Paste API Key",
    checkingKey: "Checking key…",
    saveEnableCloud: "Save and enable cloud",
    removeKey: "Remove key from this device",
    keyPrivacy: "This tab keeps the key for its session. VoiceFind sends it through its server to AssemblyAI for indexing.",
    guideAria: "Getting started",
    guideTitle: "Find a voice note in four steps",
    inlineGuideTitle: "How do I export a WhatsApp chat?",
    iphoneLabel: "On iPhone",
    iphoneSteps: "Open the chat → tap the person or group name → Export Chat → Attach Media → Save to Files.",
    androidLabel: "On Android",
    androidSteps: "Open the chat → ⋮ → More → Export chat → Include media → save the ZIP file.",
    exportTip: "Choose Include/Attach Media so voice notes are available in the app.",
    guide1Title: "Export your WhatsApp chat with media",
    guide1Text: "On iPhone tap the chat name. On Android tap ⋮ then More. Choose Export chat and Include media.",
    guide2Title: "Save and import the ZIP",
    guide2Text: "Choose Import chat, then select the file. The ZIP stays on your device.",
    guide3Title: "Enable search inside audio",
    guide4Title: "Search and play",
    guide4Text: "As soon as a note is ready, type a word you remember and press play on a result.",
    guide3Text: "Start indexing and enter your AssemblyAI key. This sends recordings for transcription and may use your account credit.",
    chooseZip: "Choose ZIP file",
    workflowSave: "Save chat",
    workflowIndex: "Indexing",
    workflowSearch: "Search",
    savedDetail: (count: number) => `The chat and ${count} voice notes are saved on your device.`,
    indexDetail: (ready: number, total: number) => `${ready} of ${total} indexed. We send only the remaining voice notes, and results appear as soon as they complete.`,
    indexNeedsKey: "Enable your key to send recordings to AssemblyAI for indexing.",
    searchDetail: (ready: number) => `${ready} voice notes are ready to search and listen to. Text and audio stay saved until you delete them.`,
  },
} as const;

function tabCloudKey(value?: string) {
  try {
    if (value === "") window.sessionStorage.removeItem(CLOUD_KEY_STORAGE);
    else if (value !== undefined) window.sessionStorage.setItem(CLOUD_KEY_STORAGE, value);
    return window.sessionStorage.getItem(CLOUD_KEY_STORAGE) ?? "";
  } catch { return ""; }
}

function localSecret(key: string) {
  try {
    return window.localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function storeLocalSecret(key: string, value: string) {
  try {
    if (value) window.localStorage.setItem(key, value);
    else window.localStorage.removeItem(key);
  } catch {
    // Indexed chat data still works when Safari blocks localStorage.
  }
}

function initialLanguage(): Language {
  try {
    const defaultVersion = window.localStorage.getItem(LANGUAGE_DEFAULT_VERSION_STORAGE);
    if (!defaultVersion) {
      window.localStorage.setItem(LANGUAGE_DEFAULT_VERSION_STORAGE, "1");
      window.localStorage.setItem(LANGUAGE_STORAGE, "en");
      return "en";
    }
  } catch {
    return "en";
  }
  return localSecret(LANGUAGE_STORAGE) === "ar" ? "ar" : "en";
}

async function requestScreenWakeLock() {
  const wakeNavigator = navigator as Navigator & {
    wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> };
  };
  try {
    return await wakeNavigator.wakeLock?.request("screen") ?? null;
  } catch {
    return null;
  }
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function highlightedText(text: string, query: string) {
  const terms = query.trim().split(/\s+/).filter((term) => term.length > 1);
  if (!terms.length) return text;
  const expression = new RegExp(`(${terms.map(escapeRegExp).join("|")})`, "gi");
  return text.split(expression).map((part, index) =>
    terms.some((term) => part.toLocaleLowerCase("ar") === term.toLocaleLowerCase("ar")) ? (
      <mark key={`${part}-${index}`}>{part}</mark>
    ) : (
      <span key={`${part}-${index}`}>{part}</span>
    ),
  );
}

function Icon({ name, size = 20 }: { name: "search" | "upload" | "voice" | "lock" | "cloud" | "play" | "pause" | "spark" | "trash" | "check" | "close" | "info" | "chevron"; size?: number }) {
  const paths: Record<string, ReactNode> = {
    search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></>,
    upload: <><path d="M12 16V4" /><path d="m7 9 5-5 5 5" /><path d="M5 20h14" /></>,
    voice: <><rect x="9" y="3" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6" /></>,
    lock: <><rect x="5" y="10" width="14" height="11" rx="3" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>,
    cloud: <path d="M7 18h10a4 4 0 0 0 .7-7.9A6 6 0 0 0 6.3 8.4 4.8 4.8 0 0 0 7 18Z" />,
    play: <path d="m9 7 8 5-8 5Z" fill="currentColor" stroke="none" />,
    pause: <><path d="M9 8v8M15 8v8" /></>,
    spark: <><path d="m12 3 1.4 4.1L17.5 8.5l-4.1 1.4L12 14l-1.4-4.1-4.1-1.4 4.1-1.4Z" /><path d="m18 15 .7 2.3L21 18l-2.3.7L18 21l-.7-2.3L15 18l2.3-.7Z" /></>,
    trash: <><path d="M4 7h16M9 7V4h6v3M7 7l1 14h8l1-14M10 11v6M14 11v6" /></>,
    check: <path d="m5 12 4 4L19 6" />,
    close: <path d="m6 6 12 12M18 6 6 18" />,
    info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7h.01" /></>,
    chevron: <path d="m9 18 6-6-6-6" />,
  };
  return <svg aria-hidden="true" className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}

function Waveform({ seed = 1, active = false }: { seed?: number; active?: boolean }) {
  const bars = Array.from({ length: 34 }, (_, index) => 4 + ((index * 7 + seed * 11) % 17));
  return <div className={`waveform ${active ? "is-active" : ""}`} aria-hidden="true">{bars.map((height, index) => <i key={index} style={{ height }} />)}</div>;
}

export default function Home() {
  const [language, setLanguage] = useState<Language>("en");
  const [chats, setChats] = useState<Chat[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [query, setQuery] = useState("");
  const [audioNoteId, setAudioNoteId] = useState<string | null>(null);
  const [importState, setImportState] = useState<ImportState>({ stage: "idle", message: "" });
  const [importName, setImportName] = useState("");
  const [importProgress, setImportProgress] = useState({ done: 0, total: 0 });
  const [notice, setNotice] = useState<string | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [modelProgress, setModelProgress] = useState({ value: 0, message: "" });
  const [indexFeedback, setIndexFeedback] = useState<IndexFeedback | null>(null);
  const [cloudKey, setCloudKey] = useState("");
  const [cloudKeyDraft, setCloudKeyDraft] = useState("");
  const [cloudSetupOpen, setCloudSetupOpen] = useState(false);
  const [cloudSetupError, setCloudSetupError] = useState("");
  const [verifyingKey, setVerifyingKey] = useState(false);
  const [pendingCloudStart, setPendingCloudStart] = useState<string | null>(null);
  const [cloudCanLeave, setCloudCanLeave] = useState(false);
  const [resumeChatId, setResumeChatId] = useState<string | null>(null);
  const [visibleResultLimit, setVisibleResultLimit] = useState(INITIAL_RESULT_LIMIT);
  const fileInput = useRef<HTMLInputElement>(null);
  const [loadingChats, setLoadingChats] = useState(true);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Chat | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteProgress, setDeleteProgress] = useState<DeletionProgress | null>(null);
  const [stoppingDelete, setStoppingDelete] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const deleteRun = useRef<AbortController | null>(null);
  const [cleanupCount, setCleanupCount] = useState(0);
  const importingRef = useRef(false);
  const mounted = useRef(true);
  const cleanupRunning = useRef(false);
  const activeRun = useRef<{ chatId: string; controller: AbortController } | null>(null);
  const copy = UI_COPY[language];
  const isEnglish = language === "en";

  function dismissGuide() {
    storeLocalSecret("voicefind-guide-seen-v1", "1");
    setGuideOpen(false);
  }

  function toggleLanguage() {
    const next: Language = isEnglish ? "ar" : "en";
    setLanguage(next);
    storeLocalSecret(LANGUAGE_STORAGE, next);
  }

  useEffect(() => {
    let live = true;
    mounted.current = true;
    storeLocalSecret(ADMIN_COPY_STORAGE, "");
    if (!localSecret("voicefind-guide-seen-v1")) window.queueMicrotask(() => { if (live) setGuideOpen(true); });
    storeLocalSecret(CLOUD_KEY_STORAGE, ""); // Remove keys persisted by older versions.
    const savedKey = tabCloudKey();
    const savedJob = localSecret(CLOUD_JOB_STORAGE);
    const savedPaused = localSecret(CLOUD_PAUSED_STORAGE);
    const savedLanguage = initialLanguage();
    window.queueMicrotask(() => { if (live) { setLanguage(savedLanguage); setCloudKey(savedKey); setCloudKeyDraft(savedKey); } });
    storedChats().then((items) => {
      if (!live) return;
      const imported = items.filter((chat) => !chat.demo).sort((a, b) => b.importedAt - a.importedAt);
      setChats(imported);
      const resumed = imported.find((chat) => chat.id === savedJob);
      const initial = resumed ?? imported.find((chat) => chat.id === localSecret(SELECTED_CHAT_STORAGE)) ?? imported[0];
      if (initial) { setSelectedId(initial.id); setQuery(""); }
      if (resumed && !resumed.deletion && savedKey && resumed.notes.some((note) => note.status !== "ready" || note.cloudId)) {
        if (savedPaused === resumed.id) {
          setIndexFeedback({ kind: "warning", title: savedLanguage === "en" ? "Indexing is paused" : "الفهرسة متوقفة مؤقتاً", message: savedLanguage === "en" ? "The chat and completed voice notes are saved. Press Continue all to finish the rest." : "المحادثة والفويسات المكتملة محفوظة. اضغط متابعة الكل لإكمال الباقي." });
        } else setResumeChatId(resumed.id);
      } else if (savedJob) {
        storeLocalSecret(CLOUD_JOB_STORAGE, "");
        storeLocalSecret(CLOUD_PAUSED_STORAGE, "");
      }
    }).catch((error) => {
      if (live) setNotice(error instanceof Error ? error.message : savedLanguage === "en" ? "Could not load saved chats." : "تعذّر تحميل المحادثات المحفوظة.");
    }).finally(() => { if (live) setLoadingChats(false); });
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").then((registration) => registration.update()).catch(() => undefined);
    }
    const beforeLeave = (event: BeforeUnloadEvent) => {
      if (!importingRef.current) return;
      event.preventDefault(); event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeLeave);
    return () => { live = false; mounted.current = false; activeRun.current?.controller.abort(); deleteRun.current?.abort(); window.removeEventListener("beforeunload", beforeLeave); };
  }, []);

  const processCloudCleanup = useCallback(async () => {
    if (cleanupRunning.current || importingRef.current || activeRun.current) return;
    cleanupRunning.current = true;
    try {
      const jobs = await cleanupJobs();
      if (mounted.current) setCleanupCount(jobs.length);
      if (!cloudKey || !jobs.length) return;
      const fingerprint = await fingerprintKey(cloudKey);
      const eligible = jobs.filter((job) => !job.keyFingerprint || job.keyFingerprint === fingerprint).slice(0, 25);
      if (!eligible.length) return;
      const response = await cloudRequest<{ deleted: string[] }>("/api/cloud/delete", cloudKey, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: eligible.map((job) => job.cloudId) }),
      });
      const deleted = new Set(response.deleted);
      const acknowledged = eligible.filter((job) => deleted.has(job.cloudId)).map((job) => job.id);
      if (acknowledged.length) await acknowledgeCleanup(acknowledged);
      if (mounted.current) setCleanupCount(jobs.length - acknowledged.length);
    } catch { /* Durable deletion queue is retried without blocking local use. */ }
    finally { cleanupRunning.current = false; }
  }, [cloudKey]);

  useEffect(() => {
    if (loadingChats) return;
    const initial = window.setTimeout(() => void processCloudCleanup(), 0);
    const timer = window.setInterval(() => void processCloudCleanup(), 10_000);
    return () => { window.clearTimeout(initial); window.clearInterval(timer); };
  }, [loadingChats, processCloudCleanup]);

  const selected = chats.find((chat) => chat.id === selectedId) ?? chats[0] ?? null;
  const deferredQuery = useDeferredValue(query);
  const normalizedQuery = deferredQuery.trim();
  // One pass per changed conversation, not five scans on every index update.
  const { indexedNotes, pendingCount, cloudProcessingCount, waitingToUploadCount, failedCount } = useMemo(() => {
    const counts = { indexedNotes: [] as Chat["notes"], pendingCount: 0, cloudProcessingCount: 0, waitingToUploadCount: 0, failedCount: 0 };
    for (const note of selected?.notes ?? []) {
      if (note.status === "ready") counts.indexedNotes.push(note);
      else counts.pendingCount++;
      if (note.status === "cloud") counts.cloudProcessingCount++;
      else if (["pending", "indexing", "uploading"].includes(note.status)) counts.waitingToUploadCount++;
      else if (note.status === "error") counts.failedCount++;
    }
    return counts;
  }, [selected?.notes]);
  const results = useMemo(
    () => searchNotes(indexedNotes, normalizedQuery),
    [indexedNotes, normalizedQuery],
  );
  const visibleResults = useMemo(() => results.slice(0, visibleResultLimit), [results, visibleResultLimit]);

  function changeQuery(value: string) {
    setQuery(value);
    setAudioNoteId(null);
    setVisibleResultLimit(INITIAL_RESULT_LIMIT);
  }

  async function saveCloudSetup() {
    if (transcribing) { setCloudSetupError(isEnglish ? "Pause indexing before changing the engine key." : "أوقف الفهرسة مؤقتاً قبل تغيير مفتاح المحرك."); return; }
    const candidate = cloudKeyDraft.trim();
    if (!candidate) {
      setCloudSetupError(isEnglish ? "Paste your AssemblyAI key first." : "الصق مفتاح AssemblyAI أولاً.");
      return;
    }
    setVerifyingKey(true);
    setCloudSetupError("");
    try {
      await cloudRequest<{ ok: boolean }>("/api/cloud/verify", candidate, { method: "POST" });
      tabCloudKey(candidate);
      setCloudKey(candidate);
      setCloudSetupOpen(false);
      setIndexFeedback({ kind: "done", title: isEnglish ? "Cloud engine is ready" : "صار المحرك السحابي جاهزاً", message: isEnglish ? "Your key is ready for indexing in this tab session." : "المفتاح جاهز للفهرسة في جلسة التبويب الحالية." });
      if (pendingCloudStart) {
        const target = chats.find((chat) => chat.id === pendingCloudStart);
        setPendingCloudStart(null);
        if (target) window.setTimeout(() => void indexSelectedChat(candidate, target), 0);
      }
    } catch (error) {
      setCloudSetupError(error instanceof Error ? error.message : isEnglish ? "Could not verify the key." : "تعذّر التحقق من المفتاح.");
    } finally {
      setVerifyingKey(false);
    }
  }

  function forgetCloudKey() {
    if (transcribing) return;
    if (cleanupCount || chats.some((chat) => chat.notes.some((note) => note.cloudId))) {
      setCloudSetupError(isEnglish ? "Some voice notes are still processing. Fetch the results or delete the chat first so no cloud copies remain tied to this key." : "يوجد فويسات قيد المعالجة. أكمل جلب النتائج أو احذف المحادثة أولاً كي لا تبقى نسخ سحابية مرتبطة بهذا المفتاح.");
      return;
    }
    tabCloudKey("");
    setCloudKey("");
    setCloudKeyDraft("");
    setCloudSetupError("");
  }

  function chooseExportedChat(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || loadingChats || importingRef.current) return;
    if (activeRun.current) { setNotice(isEnglish ? "Pause the current stage before starting another chat; we do not run two uploads at once." : "أوقف المرحلة الحالية مؤقتاً قبل بدء محادثة أخرى؛ لا نشغّل عمليتي رفع معاً."); return; }
    void importExportedChat(file);
  }

  async function importExportedChat(file: File) {
    importingRef.current = true;
    setImportName(file.name);
    setImportProgress({ done: 0, total: 0 });
    setIndexFeedback(null);
    setResumeChatId(null);
    setImportState({ stage: "reading", message: isEnglish ? "Reading only the chat text and voice notes, without loading the whole ZIP… keep the app open." : "نقرأ نص المحادثة والفويسات فقط، دون تحميل ZIP كاملاً… اترك التطبيق مفتوحاً." });
    try {
      const chat = await importChatArchive(file, (message, counts) => {
        if (mounted.current) { setImportState({ stage: "reading", message }); if (counts) setImportProgress(counts); }
      });
      if (!mounted.current) return;
      setChats((current) => [chat, ...current.filter((item) => item.id !== chat.id)]);
      selectChat(chat);
      setImportState({ stage: "done", message: isEnglish ? `Saved ${chat.notes.length} voice notes. The chat is ready for the next stage and your previous chats remain.` : `حُفظ ${chat.notes.length} فويس. المحادثة جاهزة للمرحلة التالية ومحادثاتك السابقة باقية.` });
      void navigator.storage?.persist?.().catch(() => undefined);
    } catch (error) {
      if (mounted.current) setImportState({ stage: "error", message: error instanceof Error ? error.message : isEnglish ? "Something went wrong while opening the file." : "حصل خطأ أثناء فتح الملف." });
    } finally { importingRef.current = false; }
  }

  function selectChat(chat: Chat | null) {
    setSelectedId(chat?.id ?? "");
    storeLocalSecret(SELECTED_CHAT_STORAGE, chat?.id ?? "");
    changeQuery("");
    setAudioNoteId(null);
    setIndexFeedback(null);
    setImportState((current) => current.stage === "error" ? { stage: "idle", message: "" } : current);
    setSidebarOpen(false);
  }

  async function indexSelectedChat(keyOverride?: string, targetChat: Chat | null = selected) {
    if (!targetChat) return;
    if (importingRef.current) { setNotice(isEnglish ? "Wait for chat saving to finish first." : "انتظر انتهاء حفظ المحادثة أولاً."); return; }
    if (activeRun.current || loadingChats || deletingId) {
      setNotice(isEnglish ? "Indexing is already running. You can keep browsing, or pause it before starting another chat." : "توجد فهرسة جارية. يمكنك التنقّل والاستيراد، أو إيقافها مؤقتاً لبدء محادثة أخرى.");
      return;
    }
    if (targetChat.deletion) { setDeleteTarget(targetChat); return; }
    const key = typeof keyOverride === "string" && keyOverride ? keyOverride : cloudKey || tabCloudKey();
    if (!key) { setPendingCloudStart(targetChat.id); setCloudSetupError(""); setCloudSetupOpen(true); return; }
    if (!targetChat.notes.some((note) => note.status !== "ready" || note.cloudId)) return;
    setResumeChatId(null);
    const run = { chatId: targetChat.id, controller: new AbortController() };
    activeRun.current = run;
    setActiveChatId(targetChat.id);
    setTranscribing(true);
    setIndexFeedback(null);
    setCloudCanLeave(false);
    setModelProgress({ value: 0, message: isEnglish ? "Preparing indexing and saving every result immediately…" : "نحضّر الفهرسة مع حفظ كل نتيجة فوراً…" });
    let wakeLock: Awaited<ReturnType<typeof requestScreenWakeLock>> = null;
    const execute = async () => {
      const fresh = (await storedChats()).find((chat) => chat.id === targetChat.id);
      if (!fresh) throw new Error(isEnglish ? "This chat was deleted from another window. Refresh the page to see the current chats." : "هذه المحادثة حُذفت من نافذة أخرى. حدّث الصفحة لرؤية المحادثات الحالية.");
      if (fresh.deletion) throw new Error(isEnglish ? "This chat is being deleted. Finish deletion before importing it again." : "بدأ حذف هذه المحادثة. أكمل الحذف قبل إعادة استيرادها.");
      const fingerprint = await fingerprintKey(key);
      if (fresh.keyFingerprint && fresh.keyFingerprint !== fingerprint && fresh.notes.some((note) => note.cloudId)) {
        throw new Error(isEnglish ? "This chat is tied to another key. Enter the key used to submit its voice notes to retrieve the results." : "هذه المحادثة مرتبطة بمفتاح آخر. أعد إدخال المفتاح الذي استُخدم لإرسال فويساتها لاسترجاع النتائج.");
      }
      if (run.controller.signal.aborted) return;
      storeLocalSecret(CLOUD_JOB_STORAGE, targetChat.id);
      storeLocalSecret(CLOUD_PAUSED_STORAGE, "");
      wakeLock = await requestScreenWakeLock();
      const result = await indexChat(fresh, {
        signal: run.controller.signal,
        uploadConcurrency: 5,
        loadAudio: (note) => getVoiceBlob(note.id),
        save: (records) => saveIndexNotes(targetChat.id, records, fingerprint),
        submit: (blob) => cloudRequest<{ id: string }>("/api/cloud/submit", key, { method: "POST", headers: { "Content-Type": "application/octet-stream", "x-voicefind-file-size": String(blob.size) }, body: blob }),
        status: async (ids) => {
          const data = await cloudRequest<{ results: CloudResult[] }>("/api/cloud/status", key, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }),
          });
          if (!Array.isArray(data.results) || data.results.some((item) => !item || typeof item.id !== "string" || typeof item.status !== "string")) throw new CloudRequestError(isEnglish ? "Incomplete results arrived; fetching again without resending voice notes." : "وصلت نتائج غير مكتملة؛ نعيد جلبها دون إعادة إرسال الفويسات.", "provider_unavailable");
          return data.results;
        },
        onChange: (updated) => { if (mounted.current && activeRun.current === run) setChats((current) => current.map((chat) => chat.id === updated.id && !chat.deletion ? { ...updated, keyFingerprint: fingerprint } : chat)); },
        onProgress: (progress) => {
          if (!mounted.current || activeRun.current !== run) return;
          setCloudCanLeave(!progress.uploading);
          if (!progress.uploading && wakeLock) { void wakeLock.release().catch(() => undefined); wakeLock = null; }
          setModelProgress({ value: progress.total ? Math.round(progress.ready / progress.total * 100) : 0,
            message: progress.message || (isEnglish ? `${progress.ready} of ${progress.total} indexed${progress.uploading ? ` — ${progress.waiting} waiting to upload` : ` — ${progress.cloud} in cloud`}` : `تمت فهرسة ${progress.ready} من ${progress.total}${progress.uploading ? ` — ${progress.waiting} بانتظار الإرسال` : ` — ${progress.cloud} بالسحابة`}`) });
        },
      });
      if (activeRun.current !== run || result.deleted || !mounted.current) return;
      const ready = result.chat.notes.filter((note) => note.status === "ready").length;
      const remaining = result.chat.notes.length - ready;
      if (result.paused && remaining) {
        storeLocalSecret(CLOUD_PAUSED_STORAGE, targetChat.id);
      } else {
        if (localSecret(CLOUD_JOB_STORAGE) === targetChat.id) storeLocalSecret(CLOUD_JOB_STORAGE, "");
        if (localSecret(CLOUD_PAUSED_STORAGE) === targetChat.id) storeLocalSecret(CLOUD_PAUSED_STORAGE, "");
      }
      setIndexFeedback({ chatId: targetChat.id, kind: result.paused || remaining ? "warning" : "done",
        title: isEnglish ? result.paused ? `Indexing paused — ${ready} voice notes ready` : remaining ? `${ready} voice notes indexed` : "Indexing complete and chat saved" : result.paused ? `الفهرسة متوقفة مؤقتاً — ${ready} فويس جاهز` : remaining ? `تمت فهرسة ${ready} فويس` : "اكتملت الفهرسة والمحادثة محفوظة",
        message: isEnglish ? `The chat, audio, and text stay on this device until you delete them.${remaining ? ` Press Continue all to finish ${remaining} voice notes.` : " You can search, listen, and share now."}` : `المحادثة والصوت والنص باقية على هذا الجهاز حتى تحذفها بنفسك.${remaining ? ` اضغط متابعة الكل لإكمال ${remaining} فويس.` : " يمكنك البحث والاستماع والمشاركة الآن."}` });
      void processCloudCleanup();
    };
    try {
      if (navigator.locks) {
        await navigator.locks.request("voicefind-indexing", { ifAvailable: true }, async (lock) => {
          if (!lock) throw new Error(isEnglish ? "Previous requests or indexing in another window are still running. Wait for the pause to finish, then try again." : "توجد طلبات سابقة لم تنتهِ بعد أو فهرسة في نافذة أخرى. انتظر اكتمال الإيقاف المؤقت ثم حاول مجدداً.");
          await execute();
        });
      } else await execute();
    } catch (error) {
      if (activeRun.current === run && mounted.current) {
        const invalidKey = error instanceof Error && "code" in error && error.code === "invalid_key";
        const safeToRetry = error instanceof CloudRequestError && error.retrySafe;
        if (safeToRetry) {
          setIndexFeedback({ chatId: targetChat.id, kind: "warning",
            title: isEnglish ? "Connection interrupted — retrying automatically" : "الاتصال متعثر — سنكمل تلقائياً",
            message: isEnglish ? "Completed results and submitted jobs are saved. Indexing will resume from the same point in 8 seconds." : "النتائج المكتملة والمهام المرسلة محفوظة. ستتابع الفهرسة من نفس النقطة خلال 8 ثوانٍ." });
          storeLocalSecret(CLOUD_JOB_STORAGE, targetChat.id);
          storeLocalSecret(CLOUD_PAUSED_STORAGE, "");
          window.setTimeout(() => { if (mounted.current) setResumeChatId(targetChat.id); }, 8000);
        } else {
          setIndexFeedback({ chatId: targetChat.id, kind: "error", title: isEnglish ? "Indexing stopped and previous results remain" : "توقفت الفهرسة والنتائج السابقة باقية", message: error instanceof Error ? error.message : isEnglish ? "Saving failed. Do not clear browser data, then try again." : "تعذّر الحفظ. لا تمسح بيانات المتصفح وأعد المحاولة." });
          storeLocalSecret(CLOUD_PAUSED_STORAGE, targetChat.id);
        }
        if (invalidKey) { setCloudSetupError(error.message); setCloudSetupOpen(true); }
      }
    } finally {
      if (wakeLock) await (wakeLock as { release: () => Promise<void> }).release().catch(() => undefined);
      if (activeRun.current === run) {
        activeRun.current = null;
        if (mounted.current) { setTranscribing(false); setActiveChatId(null); setCloudCanLeave(false); }
      }
    }
  }

  useEffect(() => {
    if (!resumeChatId || !cloudKey || transcribing || activeRun.current || loadingChats || importingRef.current) return;
    const chat = chats.find((item) => item.id === resumeChatId);
    if (!chat) return;
    const timer = window.setTimeout(() => { setResumeChatId(null); void indexSelectedChat(cloudKey, chat); }, 0);
    return () => window.clearTimeout(timer);
    // Only this saved-job trigger starts automatic recovery.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeChatId, cloudKey, chats, transcribing, loadingChats]);

  function cancelIndexing() {
    const run = activeRun.current;
    if (!run) return;
    run.controller.abort();
    storeLocalSecret(CLOUD_PAUSED_STORAGE, run.chatId);
    setModelProgress((current) => ({ ...current, message: isEnglish ? "Saving the last submitted voice notes; completed results stay visible…" : "نحفظ آخر الفويسات المرسلة؛ كل النتائج المكتملة تبقى ظاهرة…" }));
  }

  async function confirmDeleteChat() {
    const chat = deleteTarget;
    if (!chat || chat.demo || deleteRun.current) return;
    const controller = new AbortController();
    deleteRun.current = controller;
    setDeletingId(chat.id);
    setStoppingDelete(false);
    setDeleteError("");
    setDeleteProgress({ ...(chat.deletion ?? { removed: 0, total: chat.notes.length }), stage: "preparing" });
    const run = activeRun.current;
    if (run?.chatId === chat.id) {
      run.controller.abort();
      activeRun.current = null;
      setTranscribing(false);
      setActiveChatId(null);
    }
    setResumeChatId((id) => id === chat.id ? null : id);
    if (localSecret(CLOUD_JOB_STORAGE) === chat.id) storeLocalSecret(CLOUD_PAUSED_STORAGE, chat.id);
    const refreshRemaining = async () => {
      const fresh = (await storedChats()).find((item) => item.id === chat.id);
      if (!mounted.current) return;
      setChats((current) => current.flatMap((item) => item.id === chat.id ? fresh ? [fresh] : [] : [item]));
      setDeleteTarget(fresh ?? null);
      setDeleteProgress(fresh?.deletion ? { ...fresh.deletion, stage: "deleting" } : null);
    };
    try {
      const key = cloudKey || tabCloudKey();
      const result = await removeStoredChat(chat.id, chat.keyFingerprint || (key ? await fingerprintKey(key) : ""), {
        signal: controller.signal,
        onProgress: (progress) => { if (mounted.current) setDeleteProgress(progress); },
      });
      if (result.paused) {
        await refreshRemaining();
        setNotice(isEnglish ? "Deletion stopped. Remaining files are saved and can be deleted later. Files already deleted cannot be restored." : "أُوقف الحذف. الملفات المتبقية محفوظة ويمكن متابعة حذفها لاحقاً. ما حُذف بالفعل لا يمكن إرجاعه.");
        return;
      }
      setChats((current) => current.filter((item) => item.id !== chat.id));
      if (selectedId === chat.id) selectChat(chats.find((item) => item.id !== chat.id) ?? null);
      if (localSecret(CLOUD_JOB_STORAGE) === chat.id) storeLocalSecret(CLOUD_JOB_STORAGE, "");
      if (localSecret(CLOUD_PAUSED_STORAGE) === chat.id) storeLocalSecret(CLOUD_PAUSED_STORAGE, "");
      setDeleteTarget(null);
      setDeleteProgress(null);
      setNotice(isEnglish ? "The chat and its files were deleted from this device. Any remaining cloud cleanup will retry when the connection and key are available." : "حُذفت المحادثة وملفاتها من هذا الجهاز. أي تنظيف سحابي متبقٍ سيُعاد تلقائياً عند توفر الاتصال والمفتاح.");
      void processCloudCleanup();
    } catch (error) {
      await refreshRemaining().catch(() => undefined);
      const message = error instanceof Error ? error.message : isEnglish ? "Could not delete the chat. You can continue deleting the remaining files." : "تعذّر حذف المحادثة. يمكنك متابعة الملفات المتبقية.";
      setDeleteError(message);
      setNotice(message);
    } finally { deleteRun.current = null; setDeletingId(null); setStoppingDelete(false); }
  }

  function cancelDeleteChat() {
    if (deleteRun.current) { setStoppingDelete(true); deleteRun.current.abort(); }
    else { setDeleteTarget(null); setDeleteProgress(null); setDeleteError(""); }
  }

  const taskBusy = loadingChats || importState.stage === "reading" || Boolean(deletingId);
  const importingVisible = importState.stage === "reading" || importState.stage === "error";
  const currentStage = importingVisible ? 0 : pendingCount ? 1 : 2;
  const selectedIndexing = activeChatId === selected?.id;
  const selectedFeedback = indexFeedback && (!indexFeedback.chatId || indexFeedback.chatId === selected?.id) ? indexFeedback : null;
  const steps: WorkflowStep[] = [
    { label: copy.workflowSave, status: importingVisible ? importState.stage === "error" ? "error" : "active" : "done",
      detail: importingVisible ? importState.message : copy.savedDetail(selected?.notes.length ?? 0),
      ...(importState.stage === "reading" && importProgress.total ? { progress: importProgress.done / importProgress.total * 100 } : {}) },
    { label: copy.workflowIndex, status: selectedIndexing ? "active" : importingVisible ? "waiting" : !pendingCount ? "done" : selectedFeedback?.kind === "error" ? "error" : selectedFeedback?.kind === "warning" ? "paused" : "waiting",
      detail: selectedIndexing ? modelProgress.message : selectedFeedback?.message || (cloudKey ? copy.indexDetail(indexedNotes.length, selected?.notes.length ?? 0) : copy.indexNeedsKey),
      ...(selectedIndexing ? { progress: modelProgress.value } : {}) },
    { label: copy.workflowSearch, status: indexedNotes.length ? "done" : "waiting", detail: copy.searchDetail(indexedNotes.length) },
  ];

  return (
    <main className="app-shell" dir={copy.dir}>
      <input ref={fileInput} className="visually-hidden" type="file" accept=".zip,application/zip" aria-label={copy.fileInput} disabled={taskBusy} onChange={chooseExportedChat} />

      <aside className={`sidebar ${sidebarOpen ? "is-open" : ""}`}>
        <div className="brand-row">
          <div className="brand-mark"><span /><span /><span /><span /></div>
          <div><strong>{copy.brandTitle}</strong><small>{copy.brandSubtitle}</small></div>
          <button className="icon-button close-sidebar" onClick={() => setSidebarOpen(false)} aria-label={copy.closeMenu}><Icon name="close" /></button>
        </div>

        <button className="import-button" disabled={taskBusy} onClick={() => fileInput.current?.click()}>
          <span className="import-icon"><Icon name="upload" /></span>
          <span><strong>{loadingChats ? copy.loadingChats : importState.stage === "reading" ? copy.importing : copy.importChat}</strong><small>{taskBusy && !loadingChats ? copy.taskBusy : copy.supportsLargeZip}</small></span>
          <Icon name="chevron" size={18} />
        </button>
        <button className="export-help" onClick={() => { setSidebarOpen(false); setGuideOpen(true); }}><Icon name="info" size={14} /> {copy.exportHelp}</button>

        <div className="sidebar-heading"><span>{copy.myChats}</span><small>{chats.length}</small></div>
        <div className="chat-list">
          {chats.map((chat) => {
            const ready = chat.notes.filter((note) => note.status === "ready").length;
            return (
              <button key={chat.id} className={`chat-item ${selected?.id === chat.id ? "is-selected" : ""}`} onClick={() => selectChat(chat)}>
                <span className="avatar" style={{ background: chat.color }}>{chat.initials}</span>
                <span className="chat-copy"><strong>{chat.name}</strong><small>{copy.indexedCount(ready, chat.notes.length)}</small></span>
                <span className="online-dot" />
              </button>
            );
          })}
        </div>

      </aside>

      {sidebarOpen && <button className="sidebar-backdrop" aria-label={copy.closeMenu} onClick={() => setSidebarOpen(false)} />}

      <section className="workspace">
        <header className="topbar">
          <button className="mobile-menu" onClick={() => setSidebarOpen(true)} aria-label={copy.openChats}><span /><span /><span /></button>
          <div className="current-chat">
            {selected ? <><span className="avatar small" style={{ background: selected.color }}>{selected.initials}</span><span><small>{copy.currentChatLabel}</small><strong>{selected.name}</strong></span></>
              : <><span className="avatar small app-avatar"><Icon name="voice" /></span><span><strong>{copy.brandTitle}</strong><small>{copy.appSubtitle}</small></span></>}
          </div>
          <button className="language-toggle" type="button" onClick={toggleLanguage} aria-label={copy.languageAria}>{copy.languageToggle}</button>
          <button className="local-badge cloud-badge" title={copy.cloudTitle} onClick={() => { setCloudSetupError(""); setCloudKeyDraft(cloudKey); setCloudSetupOpen(true); }}><span className="pulse-dot" /><span>{cloudKey ? copy.cloudSaved : copy.cloudEnable}</span><Icon name="cloud" size={14} /></button>
          {selected && <button className="top-delete" disabled={loadingChats || Boolean(deletingId)} onClick={() => setDeleteTarget(selected)} aria-label={copy.deleteChat}><Icon name="trash" size={18} /></button>}
        </header>

        <div className="content-wrap">
          {selected?.deletion && <div className="background-indexing" role="status"><span>{copy.deletionBanner(selected.deletion.removed, selected.deletion.total)}</span><button onClick={() => { setDeleteProgress(null); setDeleteTarget(selected); }}>{copy.continueDelete}</button></div>}
          {!selected?.deletion && (selected || importingVisible) && <WorkflowSteps name={importingVisible ? importName : selected?.name ?? ""} steps={steps} current={currentStage} language={language}>
            {currentStage === 0 && importState.stage === "error" && <><button className="stage-primary" disabled={taskBusy} onClick={() => fileInput.current?.click()}>{copy.retryImport}</button><button className="dismiss-import-error" onClick={() => setImportState({ stage: "idle", message: "" })}>{selected ? copy.backToSavedChat : copy.backToImport}</button></>}
            {currentStage === 1 && selected && (activeChatId === selected.id
              ? <><div className={`index-progress ${cloudCanLeave ? "can-leave" : ""}`}>
                  <div className="progress-counters"><span><b>{indexedNotes.length}</b><small>{copy.readySearch}</small></span><span><b>{cloudProcessingCount}</b><small>{copy.inCloud}</small></span><span><b>{waitingToUploadCount}</b><small>{copy.waitingUpload}</small></span>{failedCount > 0 && <span className="failed"><b>{failedCount}</b><small>{copy.needsFollowup}</small></span>}</div>
                  <small>{cloudCanLeave ? copy.cloudLeaveReady : copy.keepOpenForUpload}</small>
                </div><button className="stop-indexing" onClick={cancelIndexing}>{copy.pause}</button></>
              : <button className="stage-primary start-indexing" disabled={taskBusy} onClick={() => void indexSelectedChat()}>{cloudKey ? copy.indexAllButton(Boolean(indexedNotes.length || cloudProcessingCount), pendingCount) : copy.enableCloudIndexing}</button>)}
          </WorkflowSteps>}


          {!selected && !importingVisible && <section className="import-start" aria-labelledby="import-start-title">
            <div className="import-panel">
              <div className="signal-art" aria-hidden="true">{Array.from({ length: 65 }, (_, i) => {
                const envelope = Math.sin(Math.PI * i / 64) ** .7;
                const amplitude = Math.abs(Math.sin(i * .28) * Math.cos(i * .12) + .36 * Math.sin(i * .87));
                return <i key={i} style={{ height: (3 + 78 * envelope * amplitude) + "%" }} />;
              })}</div>
            <h1 id="import-start-title">{copy.startTitle}</h1>
            <p className="hero-intro">{isEnglish ? "Find the WhatsApp voice note you remember by a word you heard." : "بتتذكّر كلمة من الفويس؟ استورد المحادثة وفتّش عنه بالكلمة."}</p>
            <button className="start-import" disabled={taskBusy} onClick={() => fileInput.current?.click()}><Icon name="upload" size={22} />{loadingChats ? copy.loadingChats : copy.importChat}</button>
            </div>
            <section className="inline-export-guide" aria-labelledby="inline-export-title">
              <div className="inline-export-heading">
                <span><Icon name="info" size={17} /></span>
                <div><h2 id="inline-export-title">{copy.inlineGuideTitle}</h2><p>{copy.exportTip}</p></div>
              </div>
              <div className="platform-export-guides">
                <article><strong>{copy.iphoneLabel}</strong><p>{copy.iphoneSteps}</p></article>
                <article><strong>{copy.androidLabel}</strong><p>{copy.androidSteps}</p></article>
              </div>
            </section>
          </section>}

          {selected && <>
          <section className="search-hero compact-search">
            <div className="eyebrow"><Icon name="spark" size={17} /> {copy.askVoices}</div>
            <h1>{copy.searchHeading}</h1>
            <p>{copy.searchIntro(selected.name)}</p>
            <label className="search-box">
              <span className="search-leading"><Icon name="search" size={23} /></span>
              <input value={query} maxLength={200} aria-label={copy.searchAria} onChange={(event) => changeQuery(event.target.value)} placeholder={copy.searchPlaceholder} autoComplete="off" />
              {query && <button type="button" onClick={() => changeQuery("")} aria-label={copy.clearSearch}><Icon name="close" size={17} /></button>}
              <span className="search-action">{copy.searchAction}</span>
            </label>
          </section>

          <p className="retention-note"><Icon name="lock" size={13} /> {copy.retention}</p>
          {transcribing && activeChatId !== selected.id && <div className="background-indexing" role="status">
            <span>{copy.indexingElsewhere(chats.find((chat) => chat.id === activeChatId)?.name)}</span>
            <button onClick={() => { const chat = chats.find((item) => item.id === activeChatId); if (chat) selectChat(chat); }}>{copy.showProgress}</button>
          </div>}
          {cleanupCount > 0 && <details className="cleanup-note"><summary>{copy.cleanupSummary(cleanupCount)}</summary><p>{copy.cleanupDetail}</p></details>}

          <section className="overview-row">
            <div className="result-title">
              <div><span className="section-icon"><Icon name="voice" size={19} /></span><h2>{copy.resultsTitle(query)}</h2></div>
              <p>{copy.withinChat(selected.name)}</p>
            </div>
            <div className="mini-stats">
              <span><strong>{results.length}</strong> {copy.resultUnit}</span>
              <i />
              <span><strong>{indexedNotes.length}</strong> {copy.indexedUnit}</span>
              <i />
              <span><strong>{selected.notes.length}</strong> {copy.voiceUnit}</span>
            </div>
          </section>

          <div className="results-list">
            {visibleResults.map((note, index) => (
              <article className="voice-card" key={note.id}>
                <div className="voice-card-head">
                  <div className="message-meta"><span className="avatar micro" style={{ background: selected.color }}>{note.sender.slice(0, 1)}</span><span><strong>{note.sender}</strong><small>{note.date} · {note.time}</small></span></div>
                  <span className="match-pill"><Icon name="check" size={13} /> {copy.match}</span>
                </div>
                <p className="transcript">{highlightedText(note.transcript, query) || copy.unclearVoice}</p>
                {audioNoteId === note.id ? (
                  <VoicePlayer key={note.id} note={note} onNotice={setNotice} language={language} />
                ) : (
                  <button className="player-row open-voice" onClick={() => setAudioNoteId(note.id)} aria-label={copy.openVoiceAria(note.fileName)}>
                    <span className="play-button"><Icon name="play" size={21} /></span>
                    <Waveform seed={index + note.fileName.length} />
                    <span className="duration">{note.duration ? formatAudioTime(note.duration) : copy.listen}</span>
                  </button>
                )}
                <div className="file-row"><span>{note.fileName}</span><small>{audioNoteId === note.id ? copy.localAudio : copy.playSpeedShare}</small></div>
              </article>
            ))}
          </div>

          {visibleResults.length < results.length && (
            <button className="load-more-results" onClick={() => setVisibleResultLimit((current) => current + INITIAL_RESULT_LIMIT)}>
              {copy.loadMore(results.length - visibleResults.length)}
            </button>
          )}

          {!results.length && (
            <div className="empty-state">
              <span><Icon name="search" size={30} /></span>
              <h3>{indexedNotes.length ? copy.emptyFound : activeChatId === selected.id ? copy.emptyWaiting : copy.emptyNoIndex}</h3>
              <p>{indexedNotes.length ? copy.emptyFoundText(selected.name) : activeChatId === selected.id ? copy.emptyWaitingText : copy.emptyNoIndexText}</p>
              {indexedNotes.length > 0 && <button onClick={() => changeQuery("")}>{copy.showAllVoices}</button>}
            </div>
          )}
          </>}

          <footer className="workspace-footer"><Icon name="lock" size={14} /> {copy.footer}</footer>
        </div>
      </section>

      {notice && (
        <div className="toast" role="status"><Icon name="info" size={18} /><span>{notice}</span><button onClick={() => setNotice(null)}><Icon name="close" size={15} /></button></div>
      )}

      {deleteTarget && <DeleteChatDialog chat={deleteTarget} busy={Boolean(deletingId)} progress={deleteProgress} stopping={stoppingDelete} error={deleteError} onCancel={cancelDeleteChat} onConfirm={() => void confirmDeleteChat()} language={language} />}

      {cloudSetupOpen && (
        <div className="modal-layer" role="dialog" aria-modal="true" aria-label={copy.cloudSetupAria}>
          <button className="modal-backdrop" onClick={() => { if (!verifyingKey) { setCloudSetupOpen(false); setPendingCloudStart(null); } }} aria-label={copy.close} />
          <section className="privacy-modal cloud-setup-modal">
            <button className="modal-close" onClick={() => { setCloudSetupOpen(false); setPendingCloudStart(null); }} disabled={verifyingKey}><Icon name="close" /></button>
            <div className="privacy-lock"><Icon name="cloud" size={28} /></div>
            <h2>{copy.cloudSetupTitle}</h2>
            <p>{copy.cloudSetupText}</p>
            <a className="cloud-account-link" href="https://www.assemblyai.com/dashboard" target="_blank" rel="noreferrer"><b>1</b><span><strong>{copy.createFreeKey}</strong><small>{copy.opensAssembly}</small></span><Icon name="chevron" size={16} /></a>
            <label className="cloud-key-field">
              <span>{copy.pasteApiKey}</span>
              <input type="password" value={cloudKeyDraft} onChange={(event) => { setCloudKeyDraft(event.target.value); setCloudSetupError(""); }} placeholder="••••••••••••••••••••" dir="ltr" autoComplete="off" autoCapitalize="none" spellCheck={false} />
            </label>
            {cloudSetupError && <div className="cloud-setup-error"><Icon name="info" size={15} /> {cloudSetupError}</div>}
            <button className="primary-modal-button" onClick={saveCloudSetup} disabled={verifyingKey}>{verifyingKey ? <><span className="spinner" /> {copy.checkingKey}</> : copy.saveEnableCloud}</button>
            {cloudKey && <button className="secondary-modal-button" onClick={forgetCloudKey} disabled={transcribing}>{copy.removeKey}</button>}
            <small className="cloud-key-privacy"><Icon name="lock" size={12} /> {copy.keyPrivacy}</small>
          </section>
        </div>
      )}

      {guideOpen && (
        <dialog ref={node => { if (node && !node.open) node.showModal?.(); }} className="guide-dialog" dir={copy.dir} aria-label={copy.guideAria} onCancel={dismissGuide}>
          <div className="modal-layer">
          <button className="modal-backdrop" onClick={dismissGuide} aria-label={copy.close} />
          <section className="privacy-modal guide-modal">
            <button className="modal-close" aria-label={copy.close} onClick={dismissGuide}><Icon name="close" /></button>
            <button className="guide-language language-toggle" onClick={toggleLanguage}>{copy.languageToggle}</button>
            <div className="guide-brand"><span className="brand-mark" aria-hidden="true"><span/><span/><span/><span/></span><strong>{copy.brandTitle}</strong></div>
            <h2>{copy.guideTitle}</h2>
            <div className="export-steps">
              <div><b>1</b><span><strong>{copy.guide1Title}</strong><small>{copy.guide1Text}</small></span></div>
              <div><b>2</b><span><strong>{copy.guide2Title}</strong><small>{copy.guide2Text}</small></span></div>
              <div><b>3</b><span><strong>{copy.guide3Title}</strong><small>{copy.guide3Text}</small></span></div>
              <div><b>4</b><span><strong>{copy.guide4Title}</strong><small>{copy.guide4Text}</small></span></div>
            </div>
            <button className="primary-modal-button" onClick={() => { dismissGuide(); fileInput.current?.click(); }}>{copy.chooseZip}</button>
          </section>
        </div>
        </dialog>
      )}
    </main>
  );
}
