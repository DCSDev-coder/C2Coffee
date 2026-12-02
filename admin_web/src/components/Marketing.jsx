import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import DatePicker from "react-datepicker";
import "react-datepicker/dist/react-datepicker.css";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  Bell,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import Pagination from "./Pagination";
import PaymentServiceNotices from "./PaymentServiceNotices";
import InfoTooltip from "./InfoTooltip";
import { useResponsivePageSize } from "../utils/useResponsivePageSize";
import { showAdminError, showAdminSuccess } from "../lib/adminToast";
import { requestAdminConfirm, requestAdminPrompt } from "../lib/adminDialog";
import {
  createAdminMarketingBanner,
  deleteAdminMarketingBanner,
  getAdminApiBaseUrl,
  formatRetryCountdown,
  loadAdminMarketingBanners,
  loadAdminMarketingDrinkUsages,
  loadAdminMenu,
  loadAdminVouchers,
  notifyAdminMarketingBanner,
  sendAdminCustomerMessage,
  loadAdminCustomerMessageSchedules,
  createAdminCustomerMessageSchedule,
  cancelAdminCustomerMessageSchedule,
  updateAdminMarketingBanner,
  reorderAdminMarketingBannerSurface,
  reverseAdminMarketingDrinkUsage,
  uploadAdminMarketingPoster,
} from "../lib/adminApi";

function localYearMonth(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function parseLocalDateTimeValue(value) {
  if (!value || typeof value !== "string") return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatLocalDateTimeValue(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function monthDateRange(yearMonth) {
  const [year, month] = String(yearMonth).split("-").map(Number);
  const lastDay = new Date(year, month, 0).getDate();
  return {
    from: `${yearMonth}-01`,
    to: `${yearMonth}-${String(lastDay).padStart(2, "0")}`,
  };
}

const DEFAULT_FORM = {
  title: "",
  subtitle: "",
  imageSource: "",
  mediaType: "image",
  animationDurationMs: 0,
  bannerType: "general",
  partnerName: "",
  sponsoredLabel: true,
  ctaLabel: "",
  actionType: "none",
  actionValue: "",
  destinationType: "menu",
  targetValue: "",
  startsAt: "",
  endsAt: "",
  placement: "both",
  floatingPriority: false,
  isActive: true,
};

const bannerTypeOptions = [
  { value: "general", label: "General poster" },
  { value: "voucher", label: "Voucher poster" },
  { value: "event", label: "Event poster" },
  { value: "new_item", label: "New item poster" },
  { value: "partner", label: "Partnership" },
  { value: "social", label: "Social / entertainment poster" },
];

const customerMessageScheduleDays = [
  { value: 1, label: "Mon" },
  { value: 2, label: "Tue" },
  { value: 3, label: "Wed" },
  { value: 4, label: "Thu" },
  { value: 5, label: "Fri" },
  { value: 6, label: "Sat" },
  { value: 7, label: "Sun" },
];

function customerMessageScheduleLabel(schedule) {
  if (!schedule) return "";
  if (schedule.mode === "once") return "One time";
  if (schedule.mode === "daily") return `Every day at ${schedule.time}`;
  if (schedule.mode === "weekly") {
    const days = customerMessageScheduleDays.filter((day) => (schedule.activeDays || []).includes(day.value)).map((day) => day.label).join(", ");
    return `Every ${days || "week"} at ${schedule.time}`;
  }
  return `Every month on day ${schedule.monthlyDay} at ${schedule.time}`;
}

const RECENT_EMOJIS_STORAGE_KEY = "c2_admin_recent_emojis";
const MARKETING_EMOJI_GROUPS = [
  {
    label: "Smileys",
    icon: "😀",
    keywords: "smile happy laugh grin face cry angry love wink kiss cool",
    emojis: [
      "😀", "😃", "😄", "😁", "😆", "😅", "🤣", "😂", "🙂", "🙃", "🫠", "😉", "😊", "😇", "🥰", "😍",
      "🤩", "😘", "😗", "☺️", "😚", "😙", "🥲", "😋", "😛", "😜", "🤪", "😝", "🤑", "🤗", "🤭", "🫢",
      "🫣", "🤫", "🤔", "🫡", "🤐", "🤨", "😐", "😑", "😶", "🫥", "😏", "😒", "🙄", "😬", "😮‍💨", "🤥",
      "😌", "😔", "😪", "🤤", "😴", "😷", "🤒", "🤕", "🤢", "🤮", "🤧", "🥵", "🥶", "🥴", "😵", "🤯",
      "🤠", "🥳", "🥸", "😎", "🤓", "🧐", "😕", "🫤", "😟", "🙁", "☹️", "😮", "😯", "😲", "😳", "🥺",
      "🥹", "😦", "😧", "😨", "😰", "😥", "😢", "😭", "😱", "😖", "😣", "😞", "😓", "😩", "😫", "🥱",
      "😤", "😡", "😠", "🤬", "😈", "👿", "💀", "💩", "🤡", "👻", "👽", "🤖", "😺", "😸", "😹", "😻",
    ],
  },
  {
    label: "Gestures",
    icon: "👋",
    keywords: "hand wave clap thumbs up ok pray muscle peace point heart people",
    emojis: [
      "👋", "🤚", "🖐️", "✋", "🖖", "🫱", "🫲", "🫳", "🫴", "👌", "🤌", "🤏", "✌️", "🤞", "🫰", "🤟",
      "🤘", "🤙", "👈", "👉", "👆", "🖕", "👇", "☝️", "🫵", "👍", "👎", "✊", "👊", "🤛", "🤜", "👏",
      "🙌", "🫶", "👐", "🤲", "🤝", "🙏", "✍️", "💅", "🤳", "💪", "🦾", "👀", "👁️", "👅", "👄", "💋",
      "🙋", "🙋‍♂️", "🙋‍♀️", "💁", "💁‍♀️", "🙆", "🙆‍♀️", "🤷", "🤷‍♂️", "🤷‍♀️", "🤦", "💃", "🕺", "👯", "🧑‍🍳", "👩‍💻",
    ],
  },
  {
    label: "Food & Drinks",
    icon: "☕",
    keywords: "coffee tea matcha latte boba cup drink cake pastry cookie croissant chocolate ice cream food",
    emojis: [
      "☕", "🍵", "🧋", "🥤", "🧃", "🧉", "🥛", "🍼", "🫖", "🍹", "🍸", "🍺", "🍻", "🥂", "🍷", "🥃",
      "🧊", "🍰", "🎂", "🧁", "🥧", "🍮", "🍩", "🍪", "🥐", "🥯", "🍞", "🥖", "🥨", "🧇", "🥞", "🥪",
      "🍔", "🍟", "🍕", "🌭", "🌮", "🌯", "🥗", "🍜", "🍝", "🍣", "🍱", "🥟", "🍙", "🍚", "🍛", "🍲",
      "🍫", "🍬", "🍭", "🍯", "🍨", "🍧", "🍦", "🍓", "🍒", "🍑", "🥭", "🍍", "🥥", "🍋", "🍊", "🍉",
      "🍇", "🫐", "🍌", "🍎", "🍏", "🍐", "🥝", "🥑", "🥜", "🌰", "🍽️", "🥄", "🍴", "🥡", "🍿", "🧈",
    ],
  },
  {
    label: "Promos & Party",
    icon: "🎉",
    keywords: "party celebration promo deal sale discount voucher gift reward star crown trophy fire",
    emojis: [
      "🎉", "🎊", "🥳", "🎈", "🎁", "🎀", "🪅", "🪩", "🎆", "🎇", "🧨", "✨", "🌟", "⭐", "💫", "⚡",
      "🔥", "💥", "🎟️", "🎫", "🏷️", "💸", "💵", "💰", "🪙", "💳", "🛍️", "🛒", "📣", "📢", "🔔", "🔕",
      "📬", "📩", "💌", "📱", "🔖", "🎯", "💎", "👑", "🚀", "🏆", "🥇", "🥈", "🥉", "🏅", "🎖️", "💐",
      "🌹", "🌷", "🌸", "🌺", "🌻", "🌼", "🧸", "🕯️", "🎄", "🎃", "🧧", "🏮", "🪔", "🌙", "☪️", "🎆",
    ],
  },
  {
    label: "Hearts",
    icon: "❤️",
    keywords: "heart love pink red sparkle affection",
    emojis: [
      "❤️", "🧡", "💛", "💚", "💙", "🩵", "💜", "🤎", "🖤", "🩶", "🤍", "🩷", "💔", "❤️‍🔥", "❤️‍🩹", "❣️",
      "💕", "💞", "💓", "💗", "💖", "💘", "💝", "💟", "💌", "💋", "🫶", "🥰", "😍", "😘", "💏", "💑",
    ],
  },
  {
    label: "Nature",
    icon: "🌿",
    keywords: "nature plant leaf flower sun moon weather rain snow bear cat dog animal",
    emojis: [
      "🌿", "🌱", "🪴", "🍀", "🍃", "🍂", "🍁", "🌾", "🌵", "🌴", "🌳", "🌲", "🌸", "🌺", "🌻", "🌼",
      "🌷", "🌹", "🥀", "☀️", "🌤️", "⛅", "🌥️", "☁️", "🌦️", "🌧️", "⛈️", "🌩️", "❄️", "☃️", "🌈", "🌊",
      "🌙", "⭐", "🌟", "✨", "🔥", "💧", "💨", "🐻", "🧸", "🐱", "🐶", "🐰", "🦊", "🐼", "🐨", "🦁",
      "🐯", "🐮", "🐷", "🐸", "🐵", "🐥", "🦋", "🐝", "🐞", "🐢", "🐬", "🐳", "🦄", "🐾", "🌍", "🌏",
    ],
  },
  {
    label: "Travel & Objects",
    icon: "📍",
    keywords: "location pin store shop clock calendar music camera car bag phone lamp book",
    emojis: [
      "📍", "📌", "🗺️", "🧭", "🏪", "🏬", "🏠", "🏡", "🏢", "🚗", "🚕", "🚌", "🚆", "✈️", "🛵", "🚲",
      "⏰", "⏱️", "⏲️", "🕰️", "⌚", "📅", "🗓️", "📆", "📷", "📸", "🎥", "🎬", "🎵", "🎶", "🎧", "🎤",
      "📻", "🎸", "🎹", "📖", "📚", "📝", "✏️", "🖊️", "💡", "🔦", "🕯️", "🔑", "🔒", "🔓", "📦", "🎒",
      "👜", "☂️", "🌂", "🕶️", "👓", "💻", "🖥️", "🖨️", "📞", "🔋", "🔌", "🧲", "🪜", "🧰", "🪞", "🛋️",
    ],
  },
  {
    label: "Symbols",
    icon: "✅",
    keywords: "check cross warning alert arrow number percent new free ok cool flag malaysia",
    emojis: [
      "✅", "☑️", "✔️", "❌", "❎", "⚠️", "🚫", "⛔", "❗", "❕", "❓", "❔", "‼️", "⁉️", "💯", "🆕",
      "🆓", "🆙", "🆒", "🆗", "🆘", "🔴", "🟠", "🟡", "🟢", "🔵", "🟣", "🟤", "⚫", "⚪", "🔶", "🔷",
      "⬆️", "↗️", "➡️", "↘️", "⬇️", "↙️", "⬅️", "↖️", "↕️", "↔️", "🔄", "🔁", "▶️", "⏸️", "⏹️", "🔀",
      "➕", "➖", "✖️", "➗", "♾️", "💲", "🔗", "♻️", "™️", "©️", "®️", "0️⃣", "1️⃣", "2️⃣", "3️⃣", "4️⃣",
      "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣", "🔟", "#️⃣", "*️⃣", "🇲🇾", "🇸🇬", "🇮🇩", "🇹🇭", "🇯🇵", "🇰🇷", "🇬🇧", "🇺🇸",
    ],
  },
];

function loadRecentEmojis() {
  try {
    const raw = window.localStorage.getItem(RECENT_EMOJIS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string").slice(0, 16) : [];
  } catch {
    return [];
  }
}

function EmojiPicker({ inputRef, value, onChange, label = "Add emoji" }) {
  const [isOpen, setIsOpen] = useState(false);
  const [selectedGroup, setSelectedGroup] = useState(0);
  const [query, setQuery] = useState("");
  const [recentEmojis, setRecentEmojis] = useState(() => loadRecentEmojis());
  const pickerRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return undefined;

    const handlePointerDown = (event) => {
      if (!pickerRef.current?.contains(event.target)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === "Escape") setIsOpen(false);
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  const insertEmoji = (emoji) => {
    const field = inputRef.current;
    const currentValue = String(value ?? "");
    const start = typeof field?.selectionStart === "number" ? field.selectionStart : currentValue.length;
    const end = typeof field?.selectionEnd === "number" ? field.selectionEnd : start;
    const nextValue = `${currentValue.slice(0, start)}${emoji}${currentValue.slice(end)}`;
    onChange(nextValue);

    setRecentEmojis((prev) => {
      const next = [emoji, ...prev.filter((item) => item !== emoji)].slice(0, 16);
      try {
        window.localStorage.setItem(RECENT_EMOJIS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage write failures.
      }
      return next;
    });

    requestAnimationFrame(() => {
      field?.focus();
      const cursor = start + emoji.length;
      field?.setSelectionRange?.(cursor, cursor);
    });
  };

  const normalizedQuery = query.trim().toLowerCase();
  const visibleEmojis = normalizedQuery
    ? MARKETING_EMOJI_GROUPS.filter(
        (group) =>
          group.label.toLowerCase().includes(normalizedQuery) ||
          group.keywords.includes(normalizedQuery),
      ).flatMap((group) => group.emojis)
    : MARKETING_EMOJI_GROUPS[selectedGroup].emojis;

  return (
    <div ref={pickerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => {
          setIsOpen((current) => !current);
          setQuery("");
        }}
        aria-label={label}
        aria-expanded={isOpen}
        title={label}
        className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-gray-200 bg-white text-base transition-colors hover:border-[#2E5E58] hover:bg-[#2E5E58]/5 focus:outline-none focus:ring-2 focus:ring-[#2E5E58]/25 overflow-visible"
      >
        <span className="text-base leading-none select-none -translate-y-0.5 inline-block">😊</span>
      </button>
      {isOpen && (
        <div
          role="dialog"
          aria-label={`${label} picker`}
          className="absolute right-0 top-11 z-40 w-80 rounded-2xl border border-gray-200 bg-white p-2.5 shadow-2xl"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search category (coffee, smile, heart...)"
              className="w-full rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1.5 text-xs text-gray-800 outline-none focus:border-[#2E5E58] focus:bg-white"
            />
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              aria-label="Close emoji picker"
              className="cursor-pointer rounded-md p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
            >
              <X size={14} />
            </button>
          </div>

          {!normalizedQuery && (
            <div className="mb-2 flex gap-1 overflow-x-auto border-b border-gray-100 pb-1.5">
              {MARKETING_EMOJI_GROUPS.map((group, index) => (
                <button
                  key={group.label}
                  type="button"
                  onClick={() => setSelectedGroup(index)}
                  aria-pressed={selectedGroup === index}
                  title={group.label}
                  className={`flex shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold transition-colors ${
                    selectedGroup === index
                      ? "bg-[#2E5E58] text-white"
                      : "bg-gray-100 text-gray-600 hover:bg-[#2E5E58]/10"
                  }`}
                >
                  <span>{group.icon}</span>
                  <span>{group.label}</span>
                </button>
              ))}
            </div>
          )}

          {!normalizedQuery && recentEmojis.length > 0 && selectedGroup === 0 && (
            <div className="mb-2 border-b border-gray-100 pb-2">
              <div className="mb-1 px-1 text-[10px] font-bold uppercase tracking-wide text-gray-400">
                Recently used
              </div>
              <div className="grid grid-cols-8 gap-1">
                {recentEmojis.map((emoji, index) => (
                  <button
                    key={`recent-${emoji}-${index}`}
                    type="button"
                    onClick={() => insertEmoji(emoji)}
                    aria-label={`Insert ${emoji}`}
                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-xl hover:bg-[#2E5E58]/10 focus:bg-[#2E5E58]/10 focus:outline-none"
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="grid max-h-56 grid-cols-8 gap-1 overflow-y-auto pr-0.5">
            {visibleEmojis.length > 0 ? (
              visibleEmojis.map((emoji, index) => (
                <button
                  key={`${emoji}-${index}`}
                  type="button"
                  onClick={() => insertEmoji(emoji)}
                  aria-label={`Insert ${emoji}`}
                  className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-xl hover:bg-[#2E5E58]/10 focus:bg-[#2E5E58]/10 focus:outline-none"
                >
                  {emoji}
                </button>
              ))
            ) : (
              <p className="col-span-8 py-4 text-center text-xs text-gray-400">
                No matching emoji category.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function bannerTypeLabel(value) {
  return bannerTypeOptions.find((option) => option.value === value)?.label || value || "";
}

const destinationLabelMap = {
  reward_section: "Reward section",
  menu: "Menu",
  calendar: "Calendar",
};

const partnerActionOptions = [
  { value: "external_url", label: "Open HTTPS website" },
  { value: "email", label: "Open email inquiry" },
];

const statusClassMap = {
  Active: "bg-[#D1FADF] text-[#039855]",
  Live: "bg-[#D1FADF] text-[#039855]",
  Scheduled: "bg-[#FEF0C7] text-[#B54708]",
  Ended: "bg-[#FEE4E2] text-[#D92D20]",
  Inactive: "bg-[#E5E7EB] text-[#4B5563]",
};

function resolveImageUrl(imageSource) {
  const value = String(imageSource ?? "").trim();
  if (!value) {
    return "/c2_logo.png";
  }

  if (
    /^data:/i.test(value) ||
    /^blob:/i.test(value) ||
    /^https?:\/\//i.test(value)
  ) {
    return value;
  }

  const normalized = value.startsWith("/") ? value : `/${value}`;
  return `${getAdminApiBaseUrl()}${normalized}`;
}

function toDateTimeLocalValue(value) {
  if (!value) {
    return "";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "";
  }

  const pad = (input) => String(input).padStart(2, "0");
  return (
    [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join(
      "-",
    ) + `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

function toIsoOrNull(value) {
  if (!value) {
    return null;
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function flattenMenuItems(menuResponse) {
  const categories = Array.isArray(menuResponse?.categories)
    ? menuResponse.categories
    : [];
  return categories.flatMap((category) => {
    const items = Array.isArray(category.items) ? category.items : [];
    return items.map((item) => ({
      code: item.code,
      name: item.name,
      categoryName: category.name,
      isActive: item.is_active ?? item.isAvailable ?? true,
    }));
  });
}

function selectablePartnerCategories(menuResponse) {
  const categories = Array.isArray(menuResponse?.categories)
    ? menuResponse.categories
    : [];
  return categories
    .filter((category) => category.is_active !== false)
    .map((category) => ({
      code: String(category.code ?? "").trim(),
      name: String(category.name ?? "").trim(),
      itemCount: Array.isArray(category.items)
        ? category.items.filter((item) => item.is_active !== false).length
        : 0,
    }))
    .filter((category) => category.code && category.name)
    .sort((first, second) => first.name.localeCompare(second.name));
}

function makeEmptyForm() {
  return { ...DEFAULT_FORM };
}

function bannerStatusLabel(banner) {
  if (!banner.isActive) {
    return "Inactive";
  }

  if (!banner.startsAt && !banner.endsAt) {
    return "Active";
  }

  const now = Date.now();
  const startsAt = banner.startsAt
    ? new Date(banner.startsAt).getTime()
    : Number.NaN;
  const endsAt = banner.endsAt ? new Date(banner.endsAt).getTime() : Number.NaN;

  if (!Number.isNaN(startsAt) && now < startsAt) {
    return "Scheduled";
  }
  if (!Number.isNaN(endsAt) && now > endsAt) {
    return "Ended";
  }
  return "Live";
}

function routeLabel(banner) {
  if (banner.bannerType === "event") {
    return "Calendar before start · Menu during event";
  }
  if (banner.bannerType === "voucher") {
    return banner.destinationType === "reward_section"
      ? "Reward section"
      : "Menu";
  }
  if (banner.bannerType === "new_item") {
    return "Menu · specific item";
  }
  if (banner.bannerType === "partner") {
    const actionLabel =
      partnerActionOptions.find((option) => option.value === banner.actionType)
        ?.label || "Display only";
    return banner.targetValue
      ? `Menu category · ${actionLabel}`
      : actionLabel;
  }
  if (banner.bannerType === "social") {
    return "Open social / entertainment link";
  }
  return destinationLabelMap[banner.destinationType] || "Menu";
}

const PLACEMENT_FILTER_OPTIONS = [
  { value: "home", label: "Home" },
  { value: "profile", label: "Profile" },
  { value: "both", label: "Both" },
];

const STATUS_FILTER_OPTIONS = [
  { value: "Active", label: "Active" },
  { value: "Live", label: "Live" },
  { value: "Scheduled", label: "Scheduled" },
  { value: "Ended", label: "Ended" },
  { value: "Inactive", label: "Inactive" },
];

function MultiSelectFilterDropdown({
  allLabel,
  pluralLabel,
  options,
  selectedValues,
  onChange,
}) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState({ top: 0, left: 0 });
  const containerRef = useRef(null);
  const buttonRef = useRef(null);
  const menuRef = useRef(null);

  const updatePosition = useCallback(() => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const menuWidth = 224;
    const margin = 12;
    const left = Math.min(
      Math.max(margin, rect.left),
      Math.max(margin, window.innerWidth - menuWidth - margin),
    );
    setMenuPos({ top: rect.bottom + 6, left });
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    updatePosition();
    const handlePointerDown = (event) => {
      if (
        !containerRef.current?.contains(event.target) &&
        !menuRef.current?.contains(event.target)
      ) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, updatePosition]);

  const toggleValue = (value) => {
    if (selectedValues.includes(value)) {
      onChange(selectedValues.filter((item) => item !== value));
    } else {
      onChange([...selectedValues, value]);
    }
  };

  const count = selectedValues.length;
  const buttonText =
    count === 0
      ? allLabel
      : count === 1
        ? options.find((opt) => opt.value === selectedValues[0])?.label || selectedValues[0]
        : `${pluralLabel} (${count})`;

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => {
          if (!open) updatePosition();
          setOpen((current) => !current);
        }}
        aria-expanded={open}
        className={`inline-flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-3.5 py-2 text-sm font-medium transition-colors whitespace-nowrap min-w-[140px] ${
          count > 0
            ? "border-[#2E5E58] bg-[#EEF6F3] text-[#1F3A34]"
            : "border-gray-300 bg-white text-gray-700 hover:bg-gray-50"
        }`}
      >
        <span className="truncate max-w-[150px]">{buttonText}</span>
        <ChevronDown
          size={16}
          className={`shrink-0 transition-transform ${open ? "rotate-180 text-[#2E5E58]" : "text-gray-500"}`}
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            style={{ top: `${menuPos.top}px`, left: `${menuPos.left}px` }}
            className="fixed z-[1100] w-56 rounded-xl border border-gray-200 bg-white p-1.5 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-gray-100 px-2.5 py-1.5">
              <span className="text-[11px] font-bold uppercase tracking-wide text-gray-400">
                {pluralLabel}
              </span>
              {count > 0 && (
                <button
                  type="button"
                  onClick={() => onChange([])}
                  className="cursor-pointer text-[11px] font-semibold text-[#2E5E58] hover:underline"
                >
                  Clear
                </button>
              )}
            </div>
            <div className="mt-1 max-h-60 space-y-0.5 overflow-y-auto">
              {options.map((option) => {
                const checked = selectedValues.includes(option.value);
                return (
                  <label
                    key={option.value}
                    className={`flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors ${
                      checked
                        ? "bg-[#EEF6F3] font-semibold text-[#1F3A34]"
                        : "text-gray-700 hover:bg-gray-50"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleValue(option.value)}
                      className="h-4 w-4 rounded accent-[#2E5E58]"
                    />
                    <span className="truncate">{option.label}</span>
                  </label>
                );
              })}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

const POSTER_IMAGE_COL_WIDTH = 68;
const POSTER_COL_WIDTHS_STORAGE_KEY = "c2_admin_marketing_poster_col_widths";
const POSTER_TABLE_COLUMNS = {
  poster: { defaultWidth: 220, minWidth: 140, maxWidth: 600 },
  type: { defaultWidth: 145, minWidth: 105, maxWidth: 260 },
  route: { defaultWidth: 195, minWidth: 130, maxWidth: 360 },
  placement: { defaultWidth: 105, minWidth: 85, maxWidth: 200 },
  status: { defaultWidth: 100, minWidth: 85, maxWidth: 180 },
  floating: { defaultWidth: 130, minWidth: 105, maxWidth: 220 },
  engagement: { defaultWidth: 130, minWidth: 100, maxWidth: 240 },
  actions: { defaultWidth: 205, minWidth: 185, maxWidth: 280 },
};

function getDefaultPosterColumnWidths() {
  return Object.fromEntries(
    Object.entries(POSTER_TABLE_COLUMNS).map(([key, cfg]) => [key, cfg.defaultWidth]),
  );
}

function loadSavedPosterColumnWidths() {
  const defaults = getDefaultPosterColumnWidths();
  try {
    const raw = window.localStorage.getItem(POSTER_COL_WIDTHS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return defaults;
    const merged = { ...defaults };
    for (const [key, cfg] of Object.entries(POSTER_TABLE_COLUMNS)) {
      const value = Number(parsed[key]);
      if (Number.isFinite(value)) {
        merged[key] = Math.min(cfg.maxWidth, Math.max(cfg.minWidth, Math.round(value)));
      }
    }
    return merged;
  } catch {
    return defaults;
  }
}

const Marketing = () => {
  const itemsPerPage = useResponsivePageSize(5, 10);
  const [columnWidths, setColumnWidths] = useState(() => loadSavedPosterColumnWidths());
  const [resizingColumn, setResizingColumn] = useState(null);
  const customerMessageRequestKey = useRef(null);
  const customerMessageTitleRef = useRef(null);
  const customerMessageBodyRef = useRef(null);
  const posterTitleRef = useRef(null);
  const posterSubtitleRef = useRef(null);
  const [banners, setBanners] = useState([]);
  const [menuItems, setMenuItems] = useState([]);
  const [menuCategories, setMenuCategories] = useState([]);
  const [voucherTemplates, setVoucherTemplates] = useState([]);
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedTypes, setSelectedTypes] = useState([]);
  const [selectedPlacements, setSelectedPlacements] = useState([]);
  const [selectedStatuses, setSelectedStatuses] = useState([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [showAllBanners, setShowAllBanners] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notifyingBannerId, setNotifyingBannerId] = useState(null);
  const [reorderingBannerId, setReorderingBannerId] = useState(null);
  const [arrangeSurface, setArrangeSurface] = useState(null);
  const [sendingCustomerMessage, setSendingCustomerMessage] = useState(false);
  const [customerMessage, setCustomerMessage] = useState({ title: "", body: "" });
  const [customerMessageRetrySeconds, setCustomerMessageRetrySeconds] = useState(0);
  const [customerMessageSchedules, setCustomerMessageSchedules] = useState([]);
  const [savingCustomerMessageSchedule, setSavingCustomerMessageSchedule] = useState(false);
  const [customerMessageScheduleForm, setCustomerMessageScheduleForm] = useState({
    mode: "once",
    startsAt: "",
    endsAt: "",
    activeDays: [1],
    monthlyDay: "",
  });
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingBanner, setEditingBanner] = useState(null);
  const [selectedImageFile, setSelectedImageFile] = useState(null);
  const [selectedImagePreview, setSelectedImagePreview] = useState("");
  const [formData, setFormData] = useState(makeEmptyForm());
  const [marketingDrinkRows, setMarketingDrinkRows] = useState([]);
  const [marketingDrinkLoading, setMarketingDrinkLoading] = useState(true);
  const [marketingDrinkMonth, setMarketingDrinkMonth] = useState(localYearMonth);
  const [marketingPanel, setMarketingPanel] = useState(null);

  useEffect(() => {
    if (!selectedImageFile) {
      setSelectedImagePreview("");
      return undefined;
    }

    const previewUrl = URL.createObjectURL(selectedImageFile);
    setSelectedImagePreview(previewUrl);

    return () => {
      URL.revokeObjectURL(previewUrl);
    };
  }, [selectedImageFile]);

  const loadPageData = async () => {
    try {
      setError("");
      setLoading(true);
      const [bannerResponse, menuResponse, voucherResponse, scheduleResponse] = await Promise.all(
        [loadAdminMarketingBanners(), loadAdminMenu(), loadAdminVouchers(), loadAdminCustomerMessageSchedules()],
      );

      setBanners(
        Array.isArray(bannerResponse?.banners) ? bannerResponse.banners : [],
      );
      setMenuItems(flattenMenuItems(menuResponse));
      setMenuCategories(selectablePartnerCategories(menuResponse));
      setVoucherTemplates(
        Array.isArray(voucherResponse?.vouchers)
          ? voucherResponse.vouchers
          : [],
      );
      setCustomerMessageSchedules(
        Array.isArray(scheduleResponse?.schedules) ? scheduleResponse.schedules : [],
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load posters.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadPageData();
  }, []);

  const loadMarketingDrinkAudit = useCallback(async () => {
    try {
      setMarketingDrinkLoading(true);
      const response = await loadAdminMarketingDrinkUsages(monthDateRange(marketingDrinkMonth));
      setMarketingDrinkRows(Array.isArray(response?.usages) ? response.usages : []);
    } catch (err) {
      showAdminError(err instanceof Error ? err.message : "Unable to load complimentary drink usage.");
    } finally {
      setMarketingDrinkLoading(false);
    }
  }, [marketingDrinkMonth]);

  useEffect(() => {
    void loadMarketingDrinkAudit();
  }, [loadMarketingDrinkAudit]);

  const reverseMarketingDrinkUsage = async (row) => {
    const reason = await requestAdminPrompt({
      title: "Reverse complimentary usage",
      message: "Explain why this complimentary drink record must be reversed. The reason is retained in the audit trail.",
      inputLabel: "Reason",
      multiline: true,
      confirmLabel: "Continue",
      tone: "danger",
    });
    if (!reason?.trim()) return;
    if (!await requestAdminConfirm({ title: "Reverse complimentary usage?", message: "This restores the recorded recipe stock and keeps an immutable reversal trail.", confirmLabel: "Reverse" })) return;
    try {
      await reverseAdminMarketingDrinkUsage(row.id, reason.trim());
      showAdminSuccess("Complimentary usage reversed and stock restored.");
      await loadMarketingDrinkAudit();
    } catch (err) {
      showAdminError(err instanceof Error ? err.message : "Unable to reverse this record.");
    }
  };

  const filteredBanners = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return banners.filter((banner) => {
      const matchesSearch =
        !q ||
        String(banner.title ?? "")
          .toLowerCase()
          .includes(q) ||
        String(banner.subtitle ?? "")
          .toLowerCase()
          .includes(q) ||
        String(banner.partnerName ?? "")
          .toLowerCase()
          .includes(q) ||
        String(banner.targetLabel ?? "")
          .toLowerCase()
          .includes(q) ||
        String(banner.bannerType ?? "")
          .toLowerCase()
          .includes(q);

      const matchesType =
        selectedTypes.length > 0
          ? selectedTypes.includes(banner.bannerType)
          : true;
      const matchesPlacement =
        selectedPlacements.length > 0
          ? selectedPlacements.includes(banner.placement)
          : true;
      const matchesStatus =
        selectedStatuses.length > 0
          ? selectedStatuses.some(
              (status) =>
                status.toLowerCase() === bannerStatusLabel(banner).toLowerCase(),
            )
          : true;

      return matchesSearch && matchesType && matchesPlacement && matchesStatus;
    });
  }, [banners, searchTerm, selectedTypes, selectedPlacements, selectedStatuses]);

  const marketingUsageAudit = useMemo(() => {
    const grouped = new Map();
    for (const row of marketingDrinkRows) {
      const id = Number(row.id);
      const current = grouped.get(id) || { ...row, items: [], inventory_cost_rm: Number(row.inventory_cost_rm || 0) };
      current.items.push(`${Number(row.quantity)}× ${row.menu_item_name_snapshot}`);
      grouped.set(id, current);
    }
    return [...grouped.values()];
  }, [marketingDrinkRows]);

  const [sortKey, setSortKey] = useState("title");
  const [sortDirection, setSortDirection] = useState("asc");

  const handleSort = (key) => {
    if (sortKey === key) {
      if (sortDirection === "asc") {
        setSortDirection("desc");
      } else if (sortDirection === "desc") {
        setSortKey(null);
        setSortDirection(null);
      }
    } else {
      setSortKey(key);
      setSortDirection("asc");
    }
    setCurrentPage(1);
  };

  const sortedBanners = useMemo(() => {
    if (!sortKey || !sortDirection) return filteredBanners;

    return [...filteredBanners].sort((a, b) => {
      let valA = "";
      let valB = "";

      if (sortKey === "title") {
        valA = String(a.title || "").toLowerCase();
        valB = String(b.title || "").toLowerCase();
      } else if (sortKey === "type") {
        valA = String(bannerTypeLabel(a.bannerType) || "").toLowerCase();
        valB = String(bannerTypeLabel(b.bannerType) || "").toLowerCase();
      } else if (sortKey === "route") {
        valA = String(routeLabel(a) || "").toLowerCase();
        valB = String(routeLabel(b) || "").toLowerCase();
      } else if (sortKey === "placement") {
        valA = String(a.placement || "both").toLowerCase();
        valB = String(b.placement || "both").toLowerCase();
      } else if (sortKey === "status") {
        valA = String(bannerStatusLabel(a) || "").toLowerCase();
        valB = String(bannerStatusLabel(b) || "").toLowerCase();
      } else if (sortKey === "floating") {
        const priorityA = a.floatingPriority ? 1 : 0;
        const priorityB = b.floatingPriority ? 1 : 0;
        return sortDirection === "asc" ? priorityA - priorityB : priorityB - priorityA;
      } else if (sortKey === "engagement") {
        const clicksA = Number(a.clicks || 0);
        const clicksB = Number(b.clicks || 0);
        return sortDirection === "asc" ? clicksA - clicksB : clicksB - clicksA;
      }

      if (valA < valB) return sortDirection === "asc" ? -1 : 1;
      if (valA > valB) return sortDirection === "asc" ? 1 : -1;
      return 0;
    });
  }, [filteredBanners, sortKey, sortDirection]);

  const summaryCards = useMemo(() => {
    const activeCount = banners.filter((banner) => {
      const status = bannerStatusLabel(banner);
      return status === "Active" || status === "Live";
    }).length;
    const scheduledCount = banners.filter(
      (banner) => bannerStatusLabel(banner) === "Scheduled",
    ).length;

    return [
      {
        label: "Total posters",
        value: banners.length,
        note: "Configured in Marketing",
      },
      {
        label: "Active now",
        value: activeCount,
        note: "Visible or live to users",
      },
      { label: "Scheduled", value: scheduledCount, note: "Future campaigns" },
    ];
  }, [banners]);

  const totalPages = Math.max(
    1,
    Math.ceil(sortedBanners.length / itemsPerPage),
  );
  const currentRows = showAllBanners
    ? sortedBanners
    : sortedBanners.slice(
        (currentPage - 1) * itemsPerPage,
        currentPage * itemsPerPage,
      );

  const arrangeRows = useMemo(() => {
    if (!arrangeSurface) return [];
    const rows = banners.filter((banner) => {
      if (arrangeSurface === "partnership") return banner.bannerType === "partner";
      if (arrangeSurface === "floating") {
        return banner.bannerType !== "partner" && banner.floatingPriority;
      }
      return (
        banner.bannerType !== "partner" &&
        ["home", "both"].includes(banner.placement || "both")
      );
    });
    const orderKey = arrangeSurface === "floating"
      ? "floatingSortOrder"
      : arrangeSurface === "partnership"
        ? "partnershipSortOrder"
        : "homeSortOrder";
    return rows.sort((first, second) => {
      const order = Number(first[orderKey] ?? first.sortOrder ?? 0) -
        Number(second[orderKey] ?? second.sortOrder ?? 0);
      return order || Number(first.id) - Number(second.id);
    });
  }, [arrangeSurface, banners]);

  const moveSurfaceBanner = async (banner, direction) => {
    const index = arrangeRows.findIndex((item) => item.id === banner.id);
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= arrangeRows.length) return;

    const nextOrder = [...arrangeRows];
    [nextOrder[index], nextOrder[nextIndex]] = [nextOrder[nextIndex], nextOrder[index]];

    try {
      setReorderingBannerId(banner.id);
      setError("");
      await reorderAdminMarketingBannerSurface(
        arrangeSurface,
        nextOrder.map((item) => item.id),
      );
      await loadPageData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to arrange posters.";
      setError(msg);
      showAdminError(msg);
    } finally {
      setReorderingBannerId(null);
    }
  };

  const openCreateModal = () => {
    setEditingBanner(null);
    setFormData(makeEmptyForm());
    setSelectedImageFile(null);
    setError("");
    setIsModalOpen(true);
  };

  const openEditModal = (banner) => {
    setError("");
    setEditingBanner(banner);
    setFormData({
      title: banner.title || "",
      subtitle: banner.subtitle || "",
      imageSource: banner.imageSource || "",
      mediaType: banner.mediaType || "image",
      animationDurationMs: Number(banner.animationDurationMs || 0),
      bannerType:
        banner.bannerType === "event" || banner.destinationType === "calendar"
          ? "event"
          : banner.bannerType || "general",
      partnerName: banner.partnerName || "",
      sponsoredLabel: banner.sponsoredLabel !== false,
      ctaLabel: banner.ctaLabel || "",
      actionType:
        ["partner", "social"].includes(banner.bannerType) &&
        (!banner.actionType || banner.actionType === "none")
          ? "external_url"
          : banner.actionType || "none",
      actionValue: banner.actionValue || "",
      destinationType: banner.destinationType || "menu",
      targetValue: banner.targetValue || "",
      startsAt: toDateTimeLocalValue(banner.startsAt),
      endsAt: toDateTimeLocalValue(banner.endsAt),
      placement: banner.placement || "both",
      floatingPriority: Boolean(banner.floatingPriority),
      isActive: Boolean(banner.isActive),
    });
    setSelectedImageFile(null);
    setIsModalOpen(true);
  };

  const closeModal = () => {
    setIsModalOpen(false);
    setEditingBanner(null);
    setSelectedImageFile(null);
    setFormData(makeEmptyForm());
    setError("");
  };

  const handlePosterFileChange = (event) => {
    const file = event.target.files?.[0] || null;
    if (!file) {
      setSelectedImageFile(null);
      return;
    }

    if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type)) {
      const msg = "Upload a PNG, JPG, WEBP, or GIF poster. Video files are not supported.";
      setError(msg);
      showAdminError(msg);
      event.target.value = "";
      return;
    }

    const MAX_POSTER_FILE_SIZE = 15 * 1024 * 1024; // 15 MB
    if (file.size > MAX_POSTER_FILE_SIZE) {
      const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
      const msg = `The selected poster (${sizeMb} MB) exceeds the 15 MB limit. Please compress or resize the image before uploading.`;
      setError(msg);
      showAdminError(msg);
      event.target.value = "";
      return;
    }

    setError("");
    setSelectedImageFile(file);
  };

  const updateBannerType = (bannerType) => {
    setFormData((current) => {
      const next = {
        ...current,
        bannerType,
        targetValue: "",
        startsAt: ["event", "partner", "social"].includes(bannerType)
          ? current.startsAt
          : "",
        endsAt: ["event", "partner", "social"].includes(bannerType)
          ? current.endsAt
          : "",
      };

      if (bannerType === "event") {
        next.destinationType = "calendar";
      } else if (bannerType === "partner") {
        next.actionType =
          current.actionType === "email" ? "email" : "external_url";
        next.ctaLabel = current.ctaLabel || "Visit website";
        next.destinationType = "menu";
        next.placement = "home";
        next.floatingPriority = false;
      } else if (bannerType === "social") {
        next.actionType = "external_url";
        next.ctaLabel = current.ctaLabel || "Open link";
        next.destinationType = "menu";
      } else if (bannerType === "new_item") {
        next.destinationType = "menu";
      } else if (
        bannerType === "voucher" &&
        !["reward_section", "menu"].includes(current.destinationType)
      ) {
        next.destinationType = "reward_section";
      } else if (
        bannerType === "general" &&
        !["reward_section", "menu"].includes(current.destinationType)
      ) {
        next.destinationType = "menu";
      }

      return next;
    });
  };

  const submitBanner = async (event) => {
    event.preventDefault();

    const needsTarget =
      formData.bannerType === "voucher" || formData.bannerType === "new_item";
    const needsSchedule =
      formData.bannerType === "event" ||
      formData.destinationType === "calendar";
    const resolvedBannerType =
      formData.destinationType === "calendar" ? "event" : formData.bannerType;
    const resolvedDestinationType =
      resolvedBannerType === "event" ? "calendar" : formData.destinationType;
    const bannerTarget = String(formData.targetValue ?? "").trim();

    if (needsTarget && !bannerTarget) {
      setError("Select a target voucher or menu item.");
      return;
    }
    if (needsSchedule && (!formData.startsAt || !formData.endsAt)) {
      setError("Event posters need both start and end date.");
      return;
    }
    if (
      ["partner", "social"].includes(formData.bannerType) &&
      !formData.actionValue.trim()
    ) {
      setError("Enter the HTTPS social or entertainment link.");
      return;
    }
    if (selectedImageFile) {
      if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(selectedImageFile.type)) {
        const msg = "Upload a PNG, JPG, WEBP, or GIF poster. Video files are not supported.";
        setError(msg);
        showAdminError(msg);
        return;
      }
      const MAX_POSTER_FILE_SIZE = 15 * 1024 * 1024;
      if (selectedImageFile.size > MAX_POSTER_FILE_SIZE) {
        const sizeMb = (selectedImageFile.size / (1024 * 1024)).toFixed(1);
        const msg = `The selected poster (${sizeMb} MB) exceeds the 15 MB limit. Please compress or resize the image before uploading.`;
        setError(msg);
        showAdminError(msg);
        return;
      }
    }

    try {
      setSaving(true);
      setError("");

      let imageSource = String(formData.imageSource ?? "").trim();
      let mediaType = formData.mediaType;
      let animationDurationMs = formData.animationDurationMs;
      if (selectedImageFile) {
        const uploadResponse = await uploadAdminMarketingPoster(
          selectedImageFile,
          formData.bannerType === "partner" ? "partner" : "standard",
        );
        imageSource = uploadResponse.image_url;
        mediaType = uploadResponse.media_type;
        animationDurationMs = Number(uploadResponse.animation_duration_ms || 0);
      }

      const payload = {
        title: formData.title.trim(),
        subtitle: formData.subtitle.trim(),
        imageSource,
        mediaType,
        animationDurationMs,
        bannerType: resolvedBannerType,
        partnerName:
          resolvedBannerType === "partner" ? formData.title.trim() : null,
        sponsoredLabel: false,
        ctaLabel:
          ["partner", "social"].includes(resolvedBannerType) &&
          formData.actionType !== "none"
            ? formData.ctaLabel.trim()
            : null,
        actionType:
          ["partner", "social"].includes(resolvedBannerType)
            ? formData.actionType
            : "none",
        actionValue:
          ["partner", "social"].includes(resolvedBannerType) &&
          formData.actionType !== "none"
            ? formData.actionValue.trim()
            : null,
        destinationType: resolvedDestinationType,
        targetValue:
          needsTarget || (resolvedBannerType === "partner" && bannerTarget)
            ? bannerTarget
            : null,
        startsAt:
          needsSchedule || ["partner", "social"].includes(resolvedBannerType)
            ? toIsoOrNull(formData.startsAt)
            : null,
        endsAt:
          needsSchedule || ["partner", "social"].includes(resolvedBannerType)
            ? toIsoOrNull(formData.endsAt)
            : null,
        placement: formData.placement,
        floatingPriority: Boolean(formData.floatingPriority),
        isActive: Boolean(formData.isActive),
      };

      if (editingBanner) {
        await updateAdminMarketingBanner(editingBanner.id, payload);
      } else {
        const response = await createAdminMarketingBanner(payload);
        const recipients = Number(response?.notification?.recipients || 0);
        if (response?.notification) {
          showAdminSuccess(
            `Poster created and added to notifications for ${recipients} customer${recipients === 1 ? "" : "s"}.`,
          );
        }
      }

      await loadPageData();
      closeModal();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to save poster.";
      setError(msg);
      showAdminError(msg);
    } finally {
      setSaving(false);
    }
  };

  const removeBanner = async (banner) => {
    if (!await requestAdminConfirm({ title: "Delete poster?", message: `Delete “${banner.title}”?`, confirmLabel: "Delete", tone: "danger" })) {
      return;
    }

    try {
      setSaving(true);
      await deleteAdminMarketingBanner(banner.id);
      await loadPageData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to delete poster.";
      setError(msg);
      showAdminError(msg);
    } finally {
      setSaving(false);
    }
  };

  const notifyCustomers = async (banner) => {
    if (
      !await requestAdminConfirm({ title: "Send poster notification?", message: `Send “${banner.title}” to all active customers again?`, confirmLabel: "Send" })
    ) {
      return;
    }

    try {
      setError("");
      setNotifyingBannerId(banner.id);
      const response = await notifyAdminMarketingBanner(banner.id);
      const recipients = Number(response?.notification?.recipients || 0);
      const attemptedDevices = Number(
        response?.notification?.attemptedDevices || 0,
      );
      const deliveredDevices = Number(
        response?.notification?.deliveredDevices || 0,
      );
      const failedDevices = Number(response?.notification?.failedDevices || 0);
      showAdminSuccess(
        `Notification added for ${recipients} customer${recipients === 1 ? "" : "s"}; Firebase accepted ${deliveredDevices} of ${attemptedDevices} push request${attemptedDevices === 1 ? "" : "s"}${failedDevices > 0 ? ` (${failedDevices} failed)` : ""}.`,
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Unable to send the poster notification.";
      setError(msg);
      showAdminError(msg);
    } finally {
      setNotifyingBannerId(null);
    }
  };

  const sendCustomerMessage = async (event) => {
    event.preventDefault();
    const title = customerMessage.title.trim();
    const body = customerMessage.body.trim();
    if (!title || !body) return;

    if (!await requestAdminConfirm({ title: "Send customer message?", message: "This message will be sent to every active customer who allows marketing notifications.", confirmLabel: "Send message" })) {
      return;
    }

    try {
      setError("");
      setSendingCustomerMessage(true);
      customerMessageRequestKey.current ||= crypto.randomUUID();
      const response = await sendAdminCustomerMessage({
        title,
        body,
        idempotency_key: customerMessageRequestKey.current,
      });
      const recipients = Number(response?.message?.recipients || 0);
      const deliveredDevices = Number(response?.message?.deliveredDevices || 0);
      const acceptedIos = Number(response?.message?.acceptedByPlatform?.ios || 0);
      const acceptedAndroid = Number(response?.message?.acceptedByPlatform?.android || 0);
      showAdminSuccess(
        `Message sent to ${recipients} customer${recipients === 1 ? "" : "s"}. Firebase accepted ${deliveredDevices} push request${deliveredDevices === 1 ? "" : "s"} (${acceptedIos} iOS, ${acceptedAndroid} Android).`,
      );
      setCustomerMessage({ title: "", body: "" });
      customerMessageRequestKey.current = null;
      setCustomerMessageRetrySeconds(0);
    } catch (err) {
      setCustomerMessageRetrySeconds(Math.ceil(Number(err?.retryAfterSeconds) || 0));
      const msg = err instanceof Error ? err.message : "Unable to send the customer message.";
      setError(msg);
      showAdminError(msg);
    } finally {
      setSendingCustomerMessage(false);
    }
  };

  const scheduleCustomerMessage = async (event) => {
    event.preventDefault();
    const title = customerMessage.title.trim();
    const body = customerMessage.body.trim();
    const { mode, startsAt, endsAt, activeDays, monthlyDay } = customerMessageScheduleForm;
    if (!title || !body || !startsAt) return;
    if (mode === "weekly" && activeDays.length === 0) {
      showAdminError("Choose at least one weekday for a weekly broadcast.");
      return;
    }
    if (mode === "monthly" && !monthlyDay) {
      showAdminError("Choose the day of the month for a monthly broadcast.");
      return;
    }

    try {
      setSavingCustomerMessageSchedule(true);
      await createAdminCustomerMessageSchedule({
        title,
        body,
        mode,
        starts_at: new Date(startsAt).toISOString(),
        ends_at: mode === "once" || !endsAt ? null : new Date(endsAt).toISOString(),
        active_days: mode === "weekly" ? activeDays : [],
        monthly_day: mode === "monthly" ? Number(monthlyDay) : null,
      });
      showAdminSuccess(`Broadcast scheduled: ${customerMessageScheduleLabel({ mode, time: startsAt.slice(11, 16), activeDays, monthlyDay })}.`);
      setCustomerMessage({ title: "", body: "" });
      setCustomerMessageScheduleForm({ mode: "once", startsAt: "", endsAt: "", activeDays: [1], monthlyDay: "" });
      await loadPageData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to schedule the customer broadcast.";
      setError(msg);
      showAdminError(msg);
    } finally {
      setSavingCustomerMessageSchedule(false);
    }
  };

  const cancelCustomerMessageSchedule = async (schedule) => {
    if (!await requestAdminConfirm({ title: "Cancel scheduled broadcast?", message: `Cancel “${schedule.title}”? It will not send again.`, confirmLabel: "Cancel schedule", tone: "danger" })) return;
    try {
      await cancelAdminCustomerMessageSchedule(schedule.id);
      showAdminSuccess("Scheduled broadcast cancelled.");
      await loadPageData();
    } catch (err) {
      showAdminError(err instanceof Error ? err.message : "Unable to cancel the scheduled broadcast.");
    }
  };

  const previewIsGif =
    selectedImageFile?.type === "image/gif" || formData.mediaType === "gif";

  useEffect(() => {
    try {
      window.localStorage.setItem(
        POSTER_COL_WIDTHS_STORAGE_KEY,
        JSON.stringify(columnWidths),
      );
    } catch {
      // Ignore storage quota / private mode failures.
    }
  }, [columnWidths]);

  const hasCustomColumnWidths = useMemo(
    () =>
      Object.entries(POSTER_TABLE_COLUMNS).some(
        ([key, cfg]) => columnWidths[key] !== cfg.defaultWidth,
      ),
    [columnWidths],
  );

  const totalTableWidth = useMemo(
    () =>
      POSTER_IMAGE_COL_WIDTH +
      Object.keys(POSTER_TABLE_COLUMNS).reduce(
        (sum, key) => sum + (columnWidths[key] || POSTER_TABLE_COLUMNS[key].defaultWidth),
        0,
      ),
    [columnWidths],
  );

  const startColumnResize = useCallback(
    (colId, event) => {
      event.preventDefault();
      event.stopPropagation();
      const cfg = POSTER_TABLE_COLUMNS[colId];
      if (!cfg) return;
      const startX = event.clientX;
      const startWidth = columnWidths[colId] ?? cfg.defaultWidth;
      setResizingColumn(colId);

      const handlePointerMove = (moveEvent) => {
        const delta = moveEvent.clientX - startX;
        const nextWidth = Math.min(
          cfg.maxWidth,
          Math.max(cfg.minWidth, Math.round(startWidth + delta)),
        );
        setColumnWidths((prev) =>
          prev[colId] === nextWidth ? prev : { ...prev, [colId]: nextWidth },
        );
      };

      const handlePointerUp = () => {
        setResizingColumn(null);
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", handlePointerUp);
        window.removeEventListener("pointercancel", handlePointerUp);
      };

      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", handlePointerUp);
      window.addEventListener("pointercancel", handlePointerUp);
    },
    [columnWidths],
  );

  const resetColumnWidth = useCallback((colId) => {
    const cfg = POSTER_TABLE_COLUMNS[colId];
    if (!cfg) return;
    setColumnWidths((prev) => ({ ...prev, [colId]: cfg.defaultWidth }));
  }, []);

  const resetAllColumnWidths = useCallback(() => {
    setColumnWidths(getDefaultPosterColumnWidths());
  }, []);

  const ColumnResizeHandle = ({ colId }) => (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${colId} column`}
      title="Drag to resize column (double-click to reset)"
      onPointerDown={(event) => startColumnResize(colId, event)}
      onDoubleClick={(event) => {
        event.stopPropagation();
        resetColumnWidth(colId);
      }}
      className={`group/resize absolute right-0 top-0 bottom-0 z-20 flex w-3 cursor-col-resize select-none items-center justify-center touch-none`}
    >
      <span
        className={`h-5 w-0.5 rounded-full transition-colors ${
          resizingColumn === colId
            ? "bg-[#2E5E58] w-1"
            : "bg-gray-200 group-hover/resize:bg-[#2E5E58]"
        }`}
      />
    </div>
  );

  const SortableHeader = ({ label, columnKey, colId, info, className = "" }) => {
    const isSorted = sortKey === columnKey;
    return (
      <th className={`relative px-4 py-3 font-bold text-[11px] text-gray-500 uppercase tracking-wider border-b border-gray-100 ${className}`}>
        <div className="flex items-center gap-1.5 min-w-0 pr-2">
          <button
            type="button"
            onClick={() => handleSort(columnKey)}
            className={`group inline-flex items-center gap-1.5 hover:text-[#2E5E58] cursor-pointer focus:outline-none transition-colors select-none truncate ${
              isSorted ? "text-[#2E5E58] font-bold" : ""
            }`}
            title={`Sort by ${label} ${isSorted && sortDirection === "asc" ? "(Z to A)" : "(A to Z)"}`}
          >
            <span className="truncate">{label}</span>
            <span className="inline-flex shrink-0 items-center">
              {isSorted ? (
                sortDirection === "asc" ? (
                  <ArrowUp size={13} className="text-[#2E5E58]" strokeWidth={2.5} />
                ) : (
                  <ArrowDown size={13} className="text-[#2E5E58]" strokeWidth={2.5} />
                )
              ) : (
                <ArrowUpDown size={12} className="text-gray-300 group-hover:text-gray-500 transition-colors" />
              )}
            </span>
          </button>
          {info && <InfoTooltip content={info} title={label} />}
        </div>
        {colId && <ColumnResizeHandle colId={colId} />}
      </th>
    );
  };

  return (
    <div className="flex-1 overflow-x-hidden overflow-y-auto bg-[#F9FAFB]">
      <div className="px-4 py-4 sm:px-6 sm:py-5 lg:px-8 lg:py-6 w-full h-full flex flex-col gap-4">
        <div className="shrink-0 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-extrabold text-gray-900 tracking-tight">
                Marketing & Posters
              </h1>
              <InfoTooltip
                title="Marketing Posters"
                content="Manage visual banners displayed in the customer mobile app (Home and Profile surfaces). Posters can deep-link to vouchers, specific menu products, event schedules, or external partner sites."
              />
            </div>
            <p className="text-xs font-medium text-gray-500 mt-0.5">
              App promotional banners, partner campaigns, and customer announcements
            </p>
          </div>

          <div className="flex items-center gap-2.5 overflow-x-auto no-scrollbar pb-1 lg:pb-0 shrink-0">
            <div className="inline-flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setArrangeSurface("home")}
                className="flex items-center gap-1.5 px-3.5 py-2 bg-white border border-[#2E5E58] text-[#2E5E58] text-xs font-bold rounded-lg hover:bg-[#F5FBF9] transition-colors cursor-pointer shadow-xs whitespace-nowrap"
              >
                Arrange display
              </button>
              <InfoTooltip
                title="Display Arrangement"
                content="Configure the exact carousel sequence for Home banners, Floating cards, and Partnership posters."
              />
            </div>
            <button
              type="button"
              onClick={() => void loadPageData()}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-white border border-gray-300 text-gray-700 text-xs font-bold rounded-lg hover:bg-gray-50 transition-colors cursor-pointer shadow-xs whitespace-nowrap shrink-0"
            >
              <RefreshCw size={14} /> Refresh
            </button>
            <button
              type="button"
              onClick={openCreateModal}
              className="flex items-center gap-1.5 px-4 py-2 bg-[#2E5E58] text-white text-xs font-bold rounded-lg hover:bg-[#1F4B43] transition-colors cursor-pointer shadow-xs whitespace-nowrap shrink-0"
            >
              <Plus size={15} /> Add Poster
            </button>
          </div>
        </div>

        <section className="rounded-2xl border border-gray-200/80 bg-white p-4 sm:p-5 shadow-xs">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-gray-400">Operational tools</p>
              <p className="mt-1 text-xs text-gray-500">Open audits, service notices, and customer broadcasts only when you need them.</p>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 lg:min-w-[650px]">
              <button type="button" onClick={() => setMarketingPanel("audit")} className="flex items-center gap-2 rounded-xl border border-gray-200 px-3 py-2 text-left hover:border-[#2E5E58] hover:bg-[#F5FBF9]">
                <RefreshCw size={15} className="text-[#2E5E58]" />
                <span><span className="block text-xs font-bold text-gray-800">Complimentary drinks</span><span className="block text-[11px] text-gray-500">Monthly usage audit</span></span>
              </button>
              <button type="button" onClick={() => setMarketingPanel("payment")} className="flex items-center gap-2 rounded-xl border border-gray-200 px-3 py-2 text-left hover:border-[#2E5E58] hover:bg-[#F5FBF9]">
                <Bell size={15} className="text-[#2E5E58]" />
                <span><span className="block text-xs font-bold text-gray-800">Payment notices</span><span className="block text-[11px] text-gray-500">Schedule downtime alerts</span></span>
              </button>
              <button type="button" onClick={() => setMarketingPanel("broadcast")} className="flex items-center gap-2 rounded-xl border border-gray-200 px-3 py-2 text-left hover:border-[#2E5E58] hover:bg-[#F5FBF9]">
                <MessageSquare size={15} className="text-[#2E5E58]" />
                <span><span className="block text-xs font-bold text-gray-800">Customer broadcast</span><span className="block text-[11px] text-gray-500">Send in-app + push message</span></span>
              </button>
            </div>
          </div>
        </section>

        {marketingPanel && createPortal((
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-gray-950/40 p-3 sm:items-center sm:p-6" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setMarketingPanel(null); }}>
            <div className="max-h-[90vh] w-full max-w-6xl overflow-y-auto rounded-2xl bg-white shadow-2xl" role="dialog" aria-modal="true" aria-labelledby="marketing-panel-title">
              <div className="sticky top-0 z-10 flex items-center justify-between border-b border-gray-100 bg-white px-4 py-3 sm:px-5">
                <div>
                  <h2 id="marketing-panel-title" className="text-sm font-bold text-gray-900">{marketingPanel === "audit" ? "Complimentary Drink Audit" : marketingPanel === "payment" ? "Payment Service Notices" : "Customer Broadcast"}</h2>
                  <p className="mt-0.5 text-xs text-gray-500">{marketingPanel === "audit" ? "Review and reverse posted marketing usage." : marketingPanel === "payment" ? "Publish scheduled FPX or DuitNow QR downtime notices." : "Send an in-app and push notification to active customers."}</p>
                </div>
                <button type="button" onClick={() => setMarketingPanel(null)} className="rounded-lg p-2 text-gray-500 hover:bg-gray-100 hover:text-gray-900" aria-label="Close panel"><X size={18} /></button>
              </div>
              <div className="p-4 sm:p-5">
                {marketingPanel === "audit" && (
                  <section>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <p className="text-xs text-gray-500">These are not sales, vouchers, employee credits, or loyalty cups.</p>
                      <div className="flex items-center gap-2">
                        <label className="sr-only" htmlFor="marketing-drink-month">Audit month</label>
                        <input id="marketing-drink-month" type="month" value={marketingDrinkMonth} max={localYearMonth()} onChange={(event) => setMarketingDrinkMonth(event.target.value || localYearMonth())} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-semibold text-gray-700" />
                        <button type="button" onClick={() => void loadMarketingDrinkAudit()} className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-bold text-gray-700 hover:bg-gray-50"><RefreshCw size={14} /> Refresh audit</button>
                      </div>
                    </div>
                    <div className="mt-4 overflow-x-auto">
                      <table className="w-full min-w-[900px] text-left text-xs">
                        <thead className="border-b border-gray-100 text-[10px] uppercase tracking-wider text-gray-500"><tr><th className="px-3 py-2">Reference</th><th className="px-3 py-2">Outlet / Barista</th><th className="px-3 py-2">Purpose</th><th className="px-3 py-2">Items</th><th className="px-3 py-2">Recipe cost</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Action</th></tr></thead>
                        <tbody className="divide-y divide-gray-100">
                          {marketingDrinkLoading ? <tr><td colSpan="7" className="px-3 py-5 text-center text-gray-500">Loading complimentary usage…</td></tr> : marketingUsageAudit.length === 0 ? <tr><td colSpan="7" className="px-3 py-5 text-center text-gray-500">No complimentary drinks recorded for this month.</td></tr> : marketingUsageAudit.map((row) => <tr key={row.id}><td className="px-3 py-3 font-mono font-semibold text-gray-800">{row.usage_ref}</td><td className="px-3 py-3 text-gray-700">{row.store_name}<br /><span className="text-gray-500">{row.barista_name}</span></td><td className="px-3 py-3 text-gray-700">{String(row.purpose_code).replaceAll("_", " ")}<br /><span className="text-gray-500">{row.campaign_name || row.reason_note}</span></td><td className="px-3 py-3 text-gray-700">{row.items.join(", ")}</td><td className="px-3 py-3 tabular-nums text-gray-700">RM {Number(row.inventory_cost_rm || 0).toFixed(2)}</td><td className="px-3 py-3"><span className={`rounded-full px-2 py-1 text-[10px] font-bold ${row.status === "posted" ? "bg-green-50 text-green-700" : "bg-gray-100 text-gray-600"}`}>{row.status}</span></td><td className="px-3 py-3">{row.status === "posted" && <button type="button" onClick={() => void reverseMarketingDrinkUsage(row)} className="rounded-lg border border-red-200 px-2.5 py-1.5 font-bold text-red-700 hover:bg-red-50">Reverse</button>}</td></tr>)}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}
                {marketingPanel === "payment" && <PaymentServiceNotices />}
                {marketingPanel === "broadcast" && (
                  <div>
                    <form onSubmit={sendCustomerMessage}>
                    <div className="flex items-center justify-between gap-3"><div className="flex items-center gap-2.5"><div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#2E5E58]/10 text-[#2E5E58]"><MessageSquare size={16} /></div><div className="flex items-center gap-1.5"><h3 className="text-sm font-bold text-gray-900">Customer Broadcast</h3><InfoTooltip title="Broadcast Scope" content="Sends a push notification to active customers who enabled notifications, and records an announcement into their in-app Notifications tab." /></div></div><span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-[10px] font-bold text-gray-600">In-app + Push notification</span></div>
                    <div className="mt-3.5 flex flex-col gap-3">
                      <label className="text-xs font-semibold text-gray-700">
                        Title
                        <div className="mt-1 flex items-center gap-2">
                          <input ref={customerMessageTitleRef} required maxLength={120} value={customerMessage.title} onChange={(event) => setCustomerMessage((current) => ({ ...current, title: event.target.value }))} placeholder="e.g. A little reminder from C2 Coffee" className="w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-xs outline-none focus:border-[#2E5E58] focus:ring-1 focus:ring-[#2E5E58]" />
                          <EmojiPicker inputRef={customerMessageTitleRef} value={customerMessage.title} onChange={(title) => setCustomerMessage((current) => ({ ...current, title }))} label="Add emoji to broadcast title" />
                        </div>
                      </label>
                      <label className="text-xs font-semibold text-gray-700">
                        Message
                        <div className="mt-1 flex items-start gap-2">
                          <textarea ref={customerMessageBodyRef} required maxLength={420} rows={3} value={customerMessage.body} onChange={(event) => setCustomerMessage((current) => ({ ...current, body: event.target.value }))} placeholder="e.g. Don't forget to come by and enjoy your favourite drink today." className="w-full resize-none rounded-xl border border-gray-300 bg-white px-3 py-2 text-xs outline-none focus:border-[#2E5E58] focus:ring-1 focus:ring-[#2E5E58]" />
                          <EmojiPicker inputRef={customerMessageBodyRef} value={customerMessage.body} onChange={(body) => setCustomerMessage((current) => ({ ...current, body }))} label="Add emoji to broadcast message" />
                        </div>
                      </label>
                    </div>
                    {customerMessageRetrySeconds > 0 && <p className="mt-2 text-right text-xs font-semibold text-amber-700">Messages are temporarily rate-limited. Try again in <span className="font-mono tabular-nums">{formatRetryCountdown(customerMessageRetrySeconds)}</span>.</p>}
                    <div className="mt-3 flex justify-end"><button type="submit" disabled={sendingCustomerMessage || customerMessageRetrySeconds > 0 || !customerMessage.title.trim() || !customerMessage.body.trim()} className="inline-flex items-center gap-1.5 rounded-xl bg-[#2E5E58] px-3.5 py-2 text-xs font-bold text-white shadow-xs hover:bg-[#1F4B43] disabled:cursor-not-allowed disabled:opacity-50"><Bell size={14} />{sendingCustomerMessage ? "Sending..." : customerMessageRetrySeconds > 0 ? `Try again in ${formatRetryCountdown(customerMessageRetrySeconds)}` : "Send broadcast"}</button></div>
                  </form>
                    <form onSubmit={scheduleCustomerMessage} className="mt-6 border-t border-gray-100 pt-5">
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <h3 className="text-sm font-bold text-gray-900">Schedule this broadcast</h3>
                          <p className="mt-0.5 text-xs text-gray-500">The API will send it automatically in Asia/Kuala_Lumpur time, even when Admin Web is closed.</p>
                        </div>
                        <span className="rounded-full bg-[#EEF6F3] px-2.5 py-0.5 text-[10px] font-bold text-[#1F5A4D]">One-time or recurring</span>
                      </div>
                      <div className="mt-3.5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        <label className="text-xs font-semibold text-gray-700">Repeat
                          <select value={customerMessageScheduleForm.mode} onChange={(event) => setCustomerMessageScheduleForm((current) => ({ ...current, mode: event.target.value }))} className="mt-1 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-xs outline-none focus:border-[#2E5E58]">
                            <option value="once">One time only</option>
                            <option value="daily">Every day</option>
                            <option value="weekly">Every week</option>
                            <option value="monthly">Every month</option>
                          </select>
                        </label>
                        <div className="text-xs font-semibold text-gray-700">
                          <span className="block">First send time</span>
                          <div className="mt-1">
                            <DatePicker
                              selected={parseLocalDateTimeValue(customerMessageScheduleForm.startsAt)}
                              onChange={(date) =>
                                setCustomerMessageScheduleForm((current) => ({
                                  ...current,
                                  startsAt: formatLocalDateTimeValue(date),
                                }))
                              }
                              showTimeSelect
                              timeIntervals={15}
                              timeCaption="Time"
                              dateFormat="dd/MM/yyyy, hh:mm aa"
                              placeholderText="Select date & time"
                              portalId="root-portal"
                              popperPlacement="bottom-start"
                              wrapperClassName="w-full"
                              className="w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-xs outline-none focus:border-[#2E5E58]"
                              required
                            />
                          </div>
                        </div>
                        {customerMessageScheduleForm.mode !== "once" && (
                          <div className="text-xs font-semibold text-gray-700">
                            <span className="block">Stop repeating (optional)</span>
                            <div className="mt-1">
                              <DatePicker
                                selected={parseLocalDateTimeValue(customerMessageScheduleForm.endsAt)}
                                onChange={(date) =>
                                  setCustomerMessageScheduleForm((current) => ({
                                    ...current,
                                    endsAt: formatLocalDateTimeValue(date),
                                  }))
                                }
                                minDate={parseLocalDateTimeValue(customerMessageScheduleForm.startsAt) || undefined}
                                showTimeSelect
                                timeIntervals={15}
                                timeCaption="Time"
                                dateFormat="dd/MM/yyyy, hh:mm aa"
                                placeholderText="Optional end date & time"
                                isClearable
                                portalId="root-portal"
                                popperPlacement="bottom-start"
                                wrapperClassName="w-full"
                                className="w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-xs outline-none focus:border-[#2E5E58]"
                              />
                            </div>
                          </div>
                        )}
                        {customerMessageScheduleForm.mode === "monthly" && (
                          <label className="text-xs font-semibold text-gray-700">Day of month
                            <input required type="number" min="1" max="31" value={customerMessageScheduleForm.monthlyDay} onChange={(event) => setCustomerMessageScheduleForm((current) => ({ ...current, monthlyDay: event.target.value }))} placeholder="e.g. 15" className="mt-1 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-xs outline-none focus:border-[#2E5E58]" />
                          </label>
                        )}
                      </div>
                      {customerMessageScheduleForm.mode === "weekly" && (
                        <div className="mt-3">
                          <p className="text-xs font-semibold text-gray-700">Days of week</p>
                          <div className="mt-1.5 flex flex-wrap gap-2">
                            {customerMessageScheduleDays.map((day) => (
                              <label key={day.value} className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-semibold text-gray-700">
                                <input type="checkbox" checked={customerMessageScheduleForm.activeDays.includes(day.value)} onChange={() => setCustomerMessageScheduleForm((current) => ({ ...current, activeDays: current.activeDays.includes(day.value) ? current.activeDays.filter((value) => value !== day.value) : [...current.activeDays, day.value].sort((a, b) => a - b) }))} className="rounded text-[#2E5E58] focus:ring-[#2E5E58]" />
                                {day.label}
                              </label>
                            ))}
                          </div>
                        </div>
                      )}
                      <div className="mt-3 flex justify-end">
                        <button type="submit" disabled={savingCustomerMessageSchedule || !customerMessage.title.trim() || !customerMessage.body.trim() || !customerMessageScheduleForm.startsAt} className="inline-flex items-center gap-1.5 rounded-xl border border-[#2E5E58] bg-white px-3.5 py-2 text-xs font-bold text-[#2E5E58] hover:bg-[#F5FBF9] disabled:cursor-not-allowed disabled:opacity-50">
                          <Bell size={14} />{savingCustomerMessageSchedule ? "Scheduling..." : "Schedule broadcast"}
                        </button>
                      </div>
                    </form>
                    {customerMessageSchedules.length > 0 && (
                      <div className="mt-6 border-t border-gray-100 pt-5">
                        <div className="flex items-center justify-between gap-3"><h3 className="text-sm font-bold text-gray-900">Scheduled broadcasts</h3><button type="button" onClick={() => void loadPageData()} className="text-xs font-bold text-[#2E5E58] hover:underline">Refresh</button></div>
                        <div className="mt-3 space-y-2">
                          {customerMessageSchedules.map((schedule) => (
                            <div key={schedule.id} className="flex flex-col gap-2 rounded-xl border border-gray-200 bg-gray-50/60 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                              <div className="min-w-0"><p className="truncate text-xs font-bold text-gray-900">{schedule.title}</p><p className="mt-0.5 text-[11px] text-gray-500">{customerMessageScheduleLabel(schedule.schedule)} · Next: {schedule.status === "active" ? new Date(schedule.next_run_at).toLocaleString("en-MY") : schedule.status}</p></div>
                              <div className="flex items-center gap-2 shrink-0"><span className={`rounded-full px-2 py-1 text-[10px] font-bold ${schedule.status === "active" ? "bg-emerald-50 text-emerald-700" : schedule.status === "completed" ? "bg-blue-50 text-blue-700" : "bg-gray-100 text-gray-600"}`}>{schedule.status}</span>{schedule.status === "active" && <button type="button" onClick={() => void cancelCustomerMessageSchedule(schedule)} className="rounded-lg border border-red-200 px-2.5 py-1.5 text-[11px] font-bold text-red-700 hover:bg-red-50">Cancel</button>}</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        ), document.body)}

        {/* Poster management stays visible as the primary Marketing workflow. */}
        {marketingPanel === "__legacy__" && <>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-bold text-gray-900">Complimentary Drink Audit</h2>
              <p className="mt-0.5 text-xs text-gray-500">Current-month marketing usage recorded by baristas. These are not sales, vouchers, employee credits, or loyalty cups.</p>
            </div>
            <div className="flex items-center gap-2 w-full sm:w-auto overflow-x-auto no-scrollbar shrink-0 pb-1 sm:pb-0">
              <label className="sr-only" htmlFor="marketing-drink-month">Audit month</label>
              <input
                id="marketing-drink-month"
                type="month"
                value={marketingDrinkMonth}
                max={localYearMonth()}
                onChange={(event) => setMarketingDrinkMonth(event.target.value || localYearMonth())}
                className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-semibold text-gray-700 shrink-0"
              />
              <button type="button" onClick={() => void loadMarketingDrinkAudit()} className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-bold text-gray-700 hover:bg-gray-50 shrink-0 whitespace-nowrap">
                <RefreshCw size={14} /> Refresh audit
              </button>
            </div>
          </div>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[900px] text-left text-xs">
              <thead className="border-b border-gray-100 text-[10px] uppercase tracking-wider text-gray-500">
                <tr><th className="px-3 py-2">Reference</th><th className="px-3 py-2">Outlet / Barista</th><th className="px-3 py-2">Purpose</th><th className="px-3 py-2">Items</th><th className="px-3 py-2">Recipe cost</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Action</th></tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {marketingDrinkLoading ? (
                  <tr><td colSpan="7" className="px-3 py-5 text-center text-gray-500">Loading complimentary usage…</td></tr>
                ) : marketingUsageAudit.length === 0 ? (
                  <tr><td colSpan="7" className="px-3 py-5 text-center text-gray-500">No complimentary drinks recorded for this month.</td></tr>
                ) : marketingUsageAudit.map((row) => (
                  <tr key={row.id}>
                    <td className="px-3 py-3 font-mono font-semibold text-gray-800">{row.usage_ref}</td>
                    <td className="px-3 py-3 text-gray-700">{row.store_name}<br/><span className="text-gray-500">{row.barista_name}</span></td>
                    <td className="px-3 py-3 text-gray-700">{String(row.purpose_code).replaceAll("_", " ")}<br/><span className="text-gray-500">{row.campaign_name || row.reason_note}</span></td>
                    <td className="px-3 py-3 text-gray-700">{row.items.join(", ")}</td>
                    <td className="px-3 py-3 tabular-nums text-gray-700">RM {Number(row.inventory_cost_rm || 0).toFixed(2)}</td>
                    <td className="px-3 py-3"><span className={`rounded-full px-2 py-1 text-[10px] font-bold ${row.status === "posted" ? "bg-green-50 text-green-700" : "bg-gray-100 text-gray-600"}`}>{row.status}</span></td>
                    <td className="px-3 py-3">{row.status === "posted" && <button type="button" onClick={() => void reverseMarketingDrinkUsage(row)} className="rounded-lg border border-red-200 px-2.5 py-1.5 font-bold text-red-700 hover:bg-red-50">Reverse</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        <PaymentServiceNotices />

        <form onSubmit={sendCustomerMessage} className="rounded-2xl border border-gray-200/80 bg-white p-4 sm:p-5 shadow-xs">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#2E5E58]/10 text-[#2E5E58]">
                <MessageSquare size={16} />
              </div>
              <div className="flex items-center gap-1.5">
                <h2 className="text-sm font-bold text-gray-900 tracking-tight">Customer Broadcast</h2>
                <InfoTooltip
                  title="Broadcast Scope"
                  content="Sends a push notification to active customers who enabled notifications, and records an announcement into their in-app Notifications tab."
                />
              </div>
            </div>
            <span className="self-start sm:self-auto rounded-full bg-gray-100 px-2.5 py-0.5 text-[10px] font-bold text-gray-600">
              In-app + Push notification
            </span>
          </div>
          <div className="mt-3.5 grid gap-3 lg:grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)]">
            <label className="text-xs font-semibold text-gray-700">
              Title
              <div className="mt-1 flex items-center gap-2">
                <input ref={customerMessageTitleRef} required maxLength={120} value={customerMessage.title} onChange={(event) => setCustomerMessage((current) => ({ ...current, title: event.target.value }))} placeholder="e.g. A little reminder from C2 Coffee" className="w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-xs outline-none focus:border-[#2E5E58] focus:ring-1 focus:ring-[#2E5E58]" />
                <EmojiPicker inputRef={customerMessageTitleRef} value={customerMessage.title} onChange={(title) => setCustomerMessage((current) => ({ ...current, title }))} label="Add emoji to broadcast title" />
              </div>
            </label>
            <label className="text-xs font-semibold text-gray-700">
              Message
              <div className="mt-1 flex items-start gap-2">
                <textarea ref={customerMessageBodyRef} required maxLength={420} rows={2} value={customerMessage.body} onChange={(event) => setCustomerMessage((current) => ({ ...current, body: event.target.value }))} placeholder="e.g. Don't forget to come by and enjoy your favourite drink today." className="w-full resize-none rounded-xl border border-gray-300 bg-white px-3 py-2 text-xs outline-none focus:border-[#2E5E58] focus:ring-1 focus:ring-[#2E5E58]" />
                <EmojiPicker inputRef={customerMessageBodyRef} value={customerMessage.body} onChange={(body) => setCustomerMessage((current) => ({ ...current, body }))} label="Add emoji to broadcast message" />
              </div>
            </label>
          </div>
          {customerMessageRetrySeconds > 0 && <p className="mt-2 text-right text-xs font-semibold text-amber-700">Messages are temporarily rate-limited. Try again in <span className="font-mono tabular-nums">{formatRetryCountdown(customerMessageRetrySeconds)}</span>.</p>}
          <div className="mt-3 flex justify-end">
            <button type="submit" disabled={sendingCustomerMessage || customerMessageRetrySeconds > 0 || !customerMessage.title.trim() || !customerMessage.body.trim()} className="inline-flex items-center gap-1.5 rounded-xl bg-[#2E5E58] px-3.5 py-2 text-xs font-bold text-white shadow-xs hover:bg-[#1F4B43] disabled:cursor-not-allowed disabled:opacity-50">
              <Bell size={14} />{sendingCustomerMessage ? "Sending..." : customerMessageRetrySeconds > 0 ? `Try again in ${formatRetryCountdown(customerMessageRetrySeconds)}` : "Send broadcast"}
            </button>
          </div>
        </form>
        </>}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 shrink-0">
          {summaryCards.map((card) => (
            <div
              key={card.label}
              className="bg-white rounded-2xl border border-gray-200/80 shadow-xs px-5 py-3.5 flex items-center justify-between"
            >
              <div>
                <div className="flex items-center gap-1.5">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-gray-400">
                    {card.label}
                  </p>
                  <InfoTooltip content={card.note} title={card.label} />
                </div>
                <p className="mt-1 text-2xl font-extrabold text-gray-900 tabular-nums">
                  {card.value}
                </p>
              </div>
            </div>
          ))}
        </div>

        <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden shadow-sm flex flex-col flex-1 min-h-[440px]">
          <div className="px-5 py-4 border-b border-gray-100 flex flex-col xl:flex-row justify-between gap-3 shrink-0">
            <div className="relative w-full xl:w-96">
              <Search
                className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
                size={18}
              />
              <input
                type="text"
                placeholder="Search poster title, target, or type..."
                value={searchTerm}
                onChange={(event) => {
                  setSearchTerm(event.target.value);
                  setCurrentPage(1);
                }}
                className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1F3A34] text-sm"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5 w-full xl:w-auto shrink-0">
              <MultiSelectFilterDropdown
                allLabel="All types"
                pluralLabel="Types"
                options={bannerTypeOptions}
                selectedValues={selectedTypes}
                onChange={(next) => {
                  setSelectedTypes(next);
                  setCurrentPage(1);
                }}
              />

              <MultiSelectFilterDropdown
                allLabel="All placements"
                pluralLabel="Placements"
                options={PLACEMENT_FILTER_OPTIONS}
                selectedValues={selectedPlacements}
                onChange={(next) => {
                  setSelectedPlacements(next);
                  setCurrentPage(1);
                }}
              />

              <MultiSelectFilterDropdown
                allLabel="All statuses"
                pluralLabel="Statuses"
                options={STATUS_FILTER_OPTIONS}
                selectedValues={selectedStatuses}
                onChange={(next) => {
                  setSelectedStatuses(next);
                  setCurrentPage(1);
                }}
              />

              {(selectedTypes.length > 0 ||
                selectedPlacements.length > 0 ||
                selectedStatuses.length > 0) && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedTypes([]);
                    setSelectedPlacements([]);
                    setSelectedStatuses([]);
                    setCurrentPage(1);
                  }}
                  className="shrink-0 cursor-pointer rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-semibold text-gray-600 hover:border-[#2E5E58] hover:text-[#2E5E58] whitespace-nowrap"
                >
                  Clear filters
                </button>
              )}

              {hasCustomColumnWidths && (
                <button
                  type="button"
                  onClick={resetAllColumnWidths}
                  title="Reset table column widths to defaults"
                  className="shrink-0 cursor-pointer rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-semibold text-gray-600 hover:border-[#2E5E58] hover:text-[#2E5E58] whitespace-nowrap"
                >
                  Reset columns
                </button>
              )}
            </div>
          </div>

          <div className={`overflow-x-auto flex-1 ${resizingColumn ? "select-none cursor-col-resize" : ""}`}>
            <table
              className="table-fixed text-left text-sm min-w-full"
              style={{ width: `${totalTableWidth}px` }}
            >
              <colgroup>
                <col style={{ width: `${POSTER_IMAGE_COL_WIDTH}px` }} />
                <col style={{ width: `${columnWidths.poster}px` }} />
                <col style={{ width: `${columnWidths.type}px` }} />
                <col style={{ width: `${columnWidths.route}px` }} />
                <col style={{ width: `${columnWidths.placement}px` }} />
                <col style={{ width: `${columnWidths.status}px` }} />
                <col style={{ width: `${columnWidths.floating}px` }} />
                <col style={{ width: `${columnWidths.engagement}px` }} />
                <col style={{ width: `${columnWidths.actions}px` }} />
              </colgroup>
              <thead className="bg-gray-50/80 sticky top-0 z-10 border-b border-gray-100">
                <tr>
                  <th
                    aria-label="Poster image"
                    className="sticky left-0 z-20 bg-gray-50 px-3 py-3 text-center text-[11px] font-bold uppercase tracking-wider text-gray-500 border-b border-r border-gray-100 shadow-[4px_0_8px_-4px_rgba(0,0,0,0.06)]"
                  >
                    Img
                  </th>
                  <SortableHeader label="Poster" columnKey="title" colId="poster" />
                  <SortableHeader label="Type" columnKey="type" colId="type" />
                  <SortableHeader label="Route" columnKey="route" colId="route" />
                  <SortableHeader label="Placement" columnKey="placement" colId="placement" />
                  <SortableHeader label="Status" columnKey="status" colId="status" />
                  <SortableHeader label="Floating" columnKey="floating" colId="floating" info="Priority floating banners appear as overlay popups on the mobile app home screen." />
                  <SortableHeader label="Engagement" columnKey="engagement" colId="engagement" info="Recorded views and click-through counts from customers." />
                  <th className="relative px-4 py-3 font-bold text-[11px] text-gray-500 uppercase tracking-wider text-center border-b border-gray-100">
                    Actions
                    <ColumnResizeHandle colId="actions" />
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {currentRows.length > 0 ? (
                  currentRows.map((banner) => (
                    <tr
                      key={banner.id}
                      className="group hover:bg-gray-50 transition-colors"
                    >
                      <td className="sticky left-0 z-10 bg-white group-hover:bg-gray-50 px-3 py-3.5 border-r border-gray-100 shadow-[4px_0_8px_-4px_rgba(0,0,0,0.06)] transition-colors">
                        <img
                          src={resolveImageUrl(banner.imageSource)}
                          alt={banner.title}
                          title={banner.title}
                          className="w-11 h-11 rounded-xl object-cover border border-gray-200 bg-gray-50 mx-auto"
                        />
                      </td>
                      <td className="px-4 py-3.5 overflow-hidden">
                        <div className="min-w-0">
                          <p
                            title={banner.title}
                            className="font-semibold text-gray-900 truncate"
                          >
                            {banner.title}
                          </p>
                          <p
                            title={banner.subtitle}
                            className="text-xs text-gray-500 truncate mt-0.5"
                          >
                            {banner.subtitle}
                          </p>
                        </div>
                      </td>
                      <td className="px-4 py-3.5 overflow-hidden">
                        <span
                          title={bannerTypeLabel(banner.bannerType)}
                          className="inline-flex max-w-full truncate px-2.5 py-1 rounded-md text-xs font-bold bg-[#EAF2EF] text-[#1F3A34]"
                        >
                          {bannerTypeLabel(banner.bannerType)}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-gray-700 overflow-hidden">
                        <div className="min-w-0">
                          <p
                            title={routeLabel(banner)}
                            className="font-medium text-gray-900 truncate"
                          >
                            {routeLabel(banner)}
                          </p>
                          {banner.targetLabel ? (
                            <p
                              title={banner.targetLabel}
                              className="text-xs text-gray-500 mt-0.5 truncate"
                            >
                              {banner.targetLabel}
                            </p>
                          ) : null}
                          {["event", "partner"].includes(banner.bannerType) &&
                          banner.scheduleLabel ? (
                            <p
                              title={banner.scheduleLabel}
                              className="text-xs text-gray-500 mt-0.5 truncate"
                            >
                              {banner.scheduleLabel}
                            </p>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 text-gray-700 capitalize truncate">
                        {banner.placement || "both"}
                      </td>
                      <td className="px-4 py-3.5 overflow-hidden">
                        <span
                          className={`inline-flex px-2.5 py-1 text-xs font-bold rounded-md ${statusClassMap[bannerStatusLabel(banner)] || statusClassMap.Active}`}
                        >
                          {bannerStatusLabel(banner)}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 overflow-hidden">
                        {banner.floatingPriority ? (
                          <span className="inline-flex max-w-full truncate px-2.5 py-1 rounded-md text-xs font-bold bg-[#D1FADF] text-[#039855]">
                            Floating banner
                          </span>
                        ) : (
                          <span className="inline-flex max-w-full truncate px-2.5 py-1 rounded-md text-xs font-semibold bg-gray-100 text-gray-500">
                            Not priority
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-gray-700 overflow-hidden">
                        {banner.bannerType === "partner" ? (
                          <div className="min-w-0">
                            <p className="font-medium text-gray-900 truncate">
                              {Number(banner.clicks || 0)} clicks
                            </p>
                            <p className="text-xs text-gray-500 truncate">
                              {Number(banner.impressions || 0)} views ·{" "}
                              {Number(banner.impressions || 0) > 0
                                ? (
                                    (Number(banner.clicks || 0) /
                                      Number(banner.impressions)) *
                                    100
                                  ).toFixed(1)
                                : "0.0"}
                              % CTR
                            </p>
                          </div>
                        ) : (
                          <span className="text-gray-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-center">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void notifyCustomers(banner)}
                            disabled={
                              notifyingBannerId === banner.id ||
                              !["Active", "Live"].includes(
                                bannerStatusLabel(banner),
                              )
                            }
                            title="Send this poster to customers again"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#1F3A34] text-xs font-semibold text-[#1F3A34] bg-white hover:bg-[#EAF2EF] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
                          >
                            <Bell size={14} />{" "}
                            {notifyingBannerId === banner.id
                              ? "Sending..."
                              : "Notify"}
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(banner)}
                            className="px-2.5 py-1.5 rounded-lg border border-gray-300 text-xs font-semibold text-gray-700 bg-white hover:bg-gray-50 whitespace-nowrap"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => void removeBanner(banner)}
                            className="inline-flex items-center justify-center w-8 h-8 rounded-lg border border-gray-300 text-gray-500 bg-white hover:bg-red-50 hover:text-red-600 shrink-0"
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td
                      colSpan="9"
                      className="px-6 py-12 text-center text-gray-500"
                    >
                      {loading
                        ? "Loading posters..."
                        : "No posters configured yet."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="px-6 py-4 border-t border-gray-100 flex shrink-0">
            <Pagination
              currentPage={currentPage}
              totalPages={totalPages}
              setCurrentPage={setCurrentPage}
              itemsPerPage={itemsPerPage}
              totalItems={sortedBanners.length}
              itemName="posters"
              showAll={showAllBanners}
              onToggleShowAll={() => setShowAllBanners(!showAllBanners)}
            />
          </div>
        </div>
      </div>

      {arrangeSurface &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="fixed inset-0 z-9999 flex items-center justify-center p-4 bg-slate-900/35 backdrop-blur-md">
            <div className="w-full max-w-2xl max-h-[85vh] overflow-hidden rounded-2xl bg-white shadow-2xl border border-gray-100 flex flex-col">
              <div className="flex items-center justify-between border-b border-gray-100 px-6 py-4">
                <div>
                  <h2 className="text-lg font-bold text-gray-900">Arrange poster display</h2>
                  <p className="mt-1 text-xs text-gray-500">
                    Choose a surface, then use the arrows that appear when you hover over a poster.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setArrangeSurface(null)}
                  className="rounded-xl p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
                  aria-label="Close arrange poster display"
                >
                  <X size={20} />
                </button>
              </div>
              <div className="flex items-center gap-2 border-b border-gray-100 px-4 sm:px-6 py-3 overflow-x-auto no-scrollbar whitespace-nowrap shrink-0">
                {[
                  ["home", "Home"],
                  ["floating", "Floating"],
                  ["partnership", "Partnership"],
                ].map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setArrangeSurface(value)}
                    className={`rounded-lg px-3 py-2 text-sm font-semibold transition-colors shrink-0 whitespace-nowrap cursor-pointer ${arrangeSurface === value ? "bg-[#1F3A34] text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="overflow-y-auto p-6">
                {arrangeRows.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-gray-300 bg-gray-50 px-4 py-8 text-center text-sm text-gray-500">
                    {arrangeSurface === "floating"
                      ? "No posters are enabled as floating banners. Enable Floating banner in Edit Poster first."
                      : arrangeSurface === "partnership"
                        ? "No Partnership posters are configured yet."
                        : "No posters are configured for Home."}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {arrangeRows.map((banner, index) => (
                      <div
                        key={banner.id}
                        className="group flex items-center gap-3 rounded-xl border border-gray-200 bg-white px-3 py-2.5 hover:border-[#B7D6CC] hover:bg-[#F8FCFA]"
                      >
                        <span className="w-6 text-center text-sm font-bold text-[#1F3A34]">{index + 1}</span>
                        <img
                          src={resolveImageUrl(banner.imageSource)}
                          alt=""
                          className="h-12 w-12 shrink-0 rounded-lg object-cover border border-gray-200"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-gray-900">{banner.title}</p>
                          <p className="truncate text-xs text-gray-500">{bannerTypeLabel(banner.bannerType)}</p>
                        </div>
                        <div className="flex flex-col gap-1 opacity-80 sm:opacity-40 transition-opacity sm:group-hover:opacity-100 shrink-0">
                          <button
                            type="button"
                            onClick={() => void moveSurfaceBanner(banner, -1)}
                            disabled={Boolean(reorderingBannerId) || index === 0}
                            aria-label={`Move ${banner.title} up in ${arrangeSurface} order`}
                            className="inline-flex h-7 w-8 items-center justify-center rounded border border-gray-300 bg-white text-gray-600 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-30"
                          >
                            <ArrowUp size={14} />
                          </button>
                          <button
                            type="button"
                            onClick={() => void moveSurfaceBanner(banner, 1)}
                            disabled={Boolean(reorderingBannerId) || index === arrangeRows.length - 1}
                            aria-label={`Move ${banner.title} down in ${arrangeSurface} order`}
                            className="inline-flex h-7 w-8 items-center justify-center rounded border border-gray-300 bg-white text-gray-600 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-30"
                          >
                            <ArrowDown size={14} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="border-t border-gray-100 px-6 py-4 text-right">
                <button
                  type="button"
                  onClick={() => setArrangeSurface(null)}
                  className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50"
                >
                  Done
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {isModalOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="fixed inset-0 z-9999 flex items-center justify-center p-4 bg-slate-900/35 backdrop-blur-md animate-in fade-in duration-200">
            <div className="bg-white rounded-2xl shadow-2xl border border-gray-100 w-full max-w-3xl max-h-[92vh] overflow-hidden flex flex-col animate-in zoom-in-95 duration-200">
              <div className="px-4 sm:px-6 py-4 border-b border-gray-100 bg-white flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-bold text-gray-900">
                    {editingBanner ? "Edit Poster" : "Create Poster"}
                  </h2>
                  <InfoTooltip
                    title="Poster Dimensions"
                    content="Displayed in customer mobile app with 4:5 portrait framing (or 16:9 landscape for partners)."
                  />
                </div>
                <button
                  type="button"
                  onClick={closeModal}
                  className="p-1.5 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-lg transition-colors cursor-pointer"
                >
                  <X size={18} />
                </button>
              </div>

              <form
                onSubmit={submitBanner}
                className="p-4 sm:p-6 overflow-y-auto flex-1"
              >
                {error && (
                  <div
                    role="alert"
                    className="mb-5 flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-700 shadow-xs"
                  >
                    <AlertCircle className="h-5 w-5 shrink-0 text-red-600 mt-0.5" />
                    <div className="flex-1">
                      <p className="font-bold text-red-800">Poster Error</p>
                      <p className="mt-0.5 text-xs text-red-700 leading-relaxed">{error}</p>
                    </div>
                  </div>
                )}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                  <div className="space-y-5">
                    <div>
                      <label className="block text-xs font-medium text-gray-500 mb-1">
                        Poster Title
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          ref={posterTitleRef}
                          type="text"
                          value={formData.title}
                          onChange={(event) =>
                            setFormData((current) => ({
                              ...current,
                              title: event.target.value,
                            }))
                          }
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-[#1F3A34]"
                          placeholder="e.g. Free Drink Voucher"
                          required
                        />
                        <EmojiPicker inputRef={posterTitleRef} value={formData.title} onChange={(title) => setFormData((current) => ({ ...current, title }))} label="Add emoji to poster title" />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-gray-500 mb-1">
                        Subtitle
                      </label>
                      <div className="flex items-start gap-2">
                        <textarea
                          ref={posterSubtitleRef}
                          value={formData.subtitle}
                          onChange={(event) =>
                            setFormData((current) => ({
                              ...current,
                              subtitle: event.target.value,
                            }))
                          }
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-[#1F3A34] min-h-[92px]"
                          placeholder="A short line for the poster"
                          required
                        />
                        <EmojiPicker inputRef={posterSubtitleRef} value={formData.subtitle} onChange={(subtitle) => setFormData((current) => ({ ...current, subtitle }))} label="Add emoji to poster subtitle" />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-gray-500 mb-1">
                        Poster Type
                      </label>
                      <div className="relative">
                        <select
                          value={formData.bannerType}
                          onChange={(event) =>
                            updateBannerType(event.target.value)
                          }
                          className="peer appearance-none w-full border border-gray-200 rounded-lg px-3 py-2 pr-10 text-sm outline-none focus:border-[#1F3A34] bg-white"
                        >
                          {bannerTypeOptions.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                        <ChevronDown
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 pointer-events-none"
                          size={16}
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-gray-500 mb-1">
                        Placement
                      </label>
                      <div className="relative">
                        <select
                          value={formData.placement}
                          disabled={formData.bannerType === "partner"}
                          onChange={(event) =>
                            setFormData((current) => ({
                              ...current,
                              placement: event.target.value,
                            }))
                          }
                          className="peer appearance-none w-full border border-gray-200 rounded-lg px-3 py-2 pr-10 text-sm outline-none focus:border-[#1F3A34] bg-white disabled:bg-gray-100 disabled:text-gray-500"
                        >
                          <option value="home">Home</option>
                          <option value="profile">Profile</option>
                          <option value="both">Both</option>
                        </select>
                        <ChevronDown
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 pointer-events-none"
                          size={16}
                        />
                      </div>
                      {formData.bannerType === "partner" && (
                        <p className="mt-1 text-xs text-gray-500">
                          Partnership appears in its dedicated Home
                          section.
                        </p>
                      )}
                    </div>

                    <div className="rounded-xl border border-gray-200/80 bg-gray-50/70 px-4 py-3">
                      <label className="flex items-center justify-between text-xs font-semibold text-gray-700 cursor-pointer">
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={formData.floatingPriority}
                            disabled={formData.bannerType === "partner"}
                            onChange={(event) =>
                              setFormData((current) => ({
                                ...current,
                                floatingPriority: event.target.checked,
                              }))
                            }
                            className="h-4 w-4 rounded border-gray-300 text-[#2E5E58] focus:ring-[#2E5E58]"
                          />
                          <span>Use as floating banner</span>
                        </span>
                        <InfoTooltip
                          title="Floating Banner"
                          content="Displays as an overlay popup ad on top of the customer home screen."
                        />
                      </label>
                    </div>

                    <div className="flex items-end">
                      <label className="flex items-center gap-2 text-sm text-gray-700 font-medium">
                        <input
                          type="checkbox"
                          checked={formData.isActive}
                          onChange={(event) =>
                            setFormData((current) => ({
                              ...current,
                              isActive: event.target.checked,
                            }))
                          }
                          className="h-4 w-4 rounded border-gray-300 text-[#2E5E58] focus:ring-[#2E5E58]"
                        />
                        Publish now
                      </label>
                    </div>
                  </div>

                  <div className="space-y-5">
                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <label className="block text-xs font-semibold text-gray-700">
                          Poster Media
                        </label>
                        <span className="text-[10px] font-semibold text-gray-400">
                          {formData.bannerType === "partner" ? "1200 × 675 (16:9)" : "1080 × 1350 (4:5)"}
                        </span>
                      </div>
                      <div className="border border-dashed border-gray-300 rounded-xl p-3.5 bg-gray-50/70">
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif"
                          onChange={handlePosterFileChange}
                          className="block w-full text-xs text-gray-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-[#2E5E58] file:text-white file:text-xs file:font-semibold hover:file:bg-[#1F4B43] file:cursor-pointer"
                        />
                        <div className="mt-2 flex items-center gap-1.5 text-[11px] text-gray-400">
                          <span>PNG, JPG, WEBP, GIF (max 30s)</span>
                          <InfoTooltip
                            title="Media Guidelines"
                            content={
                              formData.bannerType === "partner"
                                ? "Artwork is prepared as 16:9 (1200 × 675). GIFs must be under 30 seconds."
                                : "Standard posters are 4:5 portrait (1080 × 1350). GIFs must be under 30 seconds."
                            }
                          />
                        </div>
                        {(selectedImageFile || formData.imageSource) && (
                          <div className="mt-3 flex items-center gap-3 pt-3 border-t border-gray-200/60">
                            <img
                              src={
                                selectedImagePreview ||
                                resolveImageUrl(formData.imageSource)
                              }
                              alt="Poster preview"
                              className="w-12 h-12 object-cover rounded-lg border border-gray-200 bg-white shrink-0"
                            />
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-bold text-gray-900 truncate">
                                {selectedImageFile
                                  ? selectedImageFile.name
                                  : "Current image"}
                              </p>
                              <p className="text-[10px] text-gray-400 truncate">
                                {selectedImageFile ? `${(selectedImageFile.size / 1024).toFixed(0)} KB` : "Stored in catalog"}
                              </p>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <div className="flex items-center gap-1.5">
                          <p className="text-xs font-bold text-gray-700">App Preview</p>
                          <InfoTooltip content="Real-time preview of how customers view this poster inside the mobile app." title="Customer View" />
                        </div>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-gray-100 text-gray-600">
                          {formData.bannerType === "partner" ? "16:9 Landscape" : "4:5 Portrait"}
                        </span>
                      </div>
                      <div
                        className={`mx-auto w-full ${formData.bannerType === "partner" ? "max-w-[420px] aspect-video" : "max-w-[280px] aspect-[4/5]"} overflow-hidden rounded-[24px] border border-gray-200 bg-gray-100 shadow-sm`}
                      >
                        {selectedImagePreview || formData.imageSource ? (
                          <img
                            src={
                              selectedImagePreview ||
                              resolveImageUrl(formData.imageSource)
                            }
                            alt="Customer poster preview"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full items-center justify-center px-8 text-center text-sm text-gray-400">
                            Your{" "}
                            {formData.bannerType === "partner"
                              ? "16:9 partner artwork"
                              : "4:5 poster"}{" "}
                            preview appears here.
                          </div>
                        )}
                      </div>
                      {previewIsGif && (
                        <p className="mt-2 text-xs font-medium text-[#1F3A34]">
                          {selectedImageFile
                            ? "GIF: its animation duration is detected when the poster is uploaded."
                            : `GIF: the customer carousel waits ${Math.max(1, Math.ceil(formData.animationDurationMs / 1000))} seconds for one full animation cycle.`}
                        </p>
                      )}
                    </div>

                    {formData.bannerType === "voucher" && (
                      <div className="space-y-4">
                        <div>
                          <label className="block text-xs font-medium text-gray-500 mb-1">
                            Route on Click
                          </label>
                          <div className="relative">
                            <select
                              value={formData.destinationType}
                              onChange={(event) =>
                                setFormData((current) => ({
                                  ...current,
                                  destinationType: event.target.value,
                                }))
                              }
                              className="peer appearance-none w-full border border-gray-200 rounded-lg px-3 py-2 pr-10 text-sm outline-none focus:border-[#1F3A34] bg-white"
                            >
                              <option value="reward_section">
                                Reward section
                              </option>
                              <option value="menu">Menu</option>
                            </select>
                            <ChevronDown
                              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 pointer-events-none"
                              size={16}
                            />
                          </div>
                        </div>

                        <div>
                          <label className="block text-xs font-medium text-gray-500 mb-1">
                            Target Voucher
                          </label>
                          <div className="relative">
                            <select
                              value={formData.targetValue}
                              onChange={(event) =>
                                setFormData((current) => ({
                                  ...current,
                                  targetValue: event.target.value,
                                }))
                              }
                              className="peer appearance-none w-full border border-gray-200 rounded-lg px-3 py-2 pr-10 text-sm outline-none focus:border-[#1F3A34] bg-white"
                            >
                              <option value="">Select a voucher</option>
                              {voucherTemplates.map((voucher) => (
                                <option
                                  key={voucher.id}
                                  value={voucher.code || String(voucher.id)}
                                >
                                  {voucher.name} · {voucher.code || `ID ${voucher.id}`}
                                </option>
                              ))}
                            </select>
                            <ChevronDown
                              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 pointer-events-none"
                              size={16}
                            />
                          </div>
                        </div>
                      </div>
                    )}

                    {formData.bannerType === "new_item" && (
                      <div className="space-y-4">
                        <div>
                          <label className="block text-xs font-medium text-gray-500 mb-1">
                            Route on Click
                          </label>
                          <div className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-700 bg-gray-50">
                            Menu
                          </div>
                        </div>

                        <div>
                          <label className="block text-xs font-medium text-gray-500 mb-1">
                            Target Menu Item
                          </label>
                          <div className="relative">
                            <select
                              value={formData.targetValue}
                              onChange={(event) =>
                                setFormData((current) => ({
                                  ...current,
                                  targetValue: event.target.value,
                                }))
                              }
                              className="peer appearance-none w-full border border-gray-200 rounded-lg px-3 py-2 pr-10 text-sm outline-none focus:border-[#1F3A34] bg-white"
                            >
                              <option value="">Select a menu item</option>
                              {menuItems.map((item) => (
                                <option key={item.code} value={item.code}>
                                  {item.name} · {item.code}
                                </option>
                              ))}
                            </select>
                            <ChevronDown
                              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 pointer-events-none"
                              size={16}
                            />
                          </div>
                        </div>
                      </div>
                    )}

                    {formData.bannerType === "event" && (
                      <div className="space-y-4">
                        <div>
                          <label className="block text-xs font-medium text-gray-500 mb-1">
                            Event Route
                          </label>
                          <div className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-700 bg-gray-50">
                            Calendar before start · Menu during the event
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div>
                            <label className="block text-xs font-medium text-gray-500 mb-1">
                              Starts At
                            </label>
                            <input
                              type="datetime-local"
                              value={formData.startsAt}
                              onChange={(event) =>
                                setFormData((current) => ({
                                  ...current,
                                  startsAt: event.target.value,
                                }))
                              }
                              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-[#1F3A34]"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-gray-500 mb-1">
                              Ends At
                            </label>
                            <input
                              type="datetime-local"
                              value={formData.endsAt}
                              onChange={(event) =>
                                setFormData((current) => ({
                                  ...current,
                                  endsAt: event.target.value,
                                }))
                              }
                              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-[#1F3A34]"
                            />
                          </div>
                        </div>
                      </div>
                    )}

                    {formData.bannerType === "partner" && (
                      <div className="space-y-4 rounded-xl border border-[#D7E4E0] bg-[#F5FAF8] p-4">
                        <div>
                          <label className="block text-xs font-medium text-gray-500 mb-1">
                            Menu Category (optional)
                          </label>
                          <select
                            value={formData.targetValue}
                            onChange={(event) =>
                              setFormData((current) => ({
                                ...current,
                                targetValue: event.target.value,
                              }))
                            }
                            className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-[#1F3A34] bg-white"
                          >
                            <option value="">Open partner website directly</option>
                            {menuCategories.map((category) => (
                              <option key={category.code} value={category.code}>
                                {category.name} ({category.itemCount} active item{category.itemCount === 1 ? "" : "s"})
                              </option>
                            ))}
                          </select>
                          <p className="mt-1 text-[11px] leading-relaxed text-gray-500">
                            When this category has active items, the banner opens it in Menu and shows a Visit Us button. If it is empty or unavailable, the current website or email action is used instead.
                          </p>
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-gray-500 mb-1">
                            Customer Action
                          </label>
                          <select
                            value={formData.actionType}
                            onChange={(event) =>
                              setFormData((current) => ({
                                ...current,
                                actionType: event.target.value,
                                actionValue: "",
                                ctaLabel: "",
                              }))
                            }
                            className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-[#1F3A34] bg-white"
                          >
                            {partnerActionOptions.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        {formData.actionType !== "none" && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div>
                              <label className="block text-xs font-medium text-gray-500 mb-1">
                                Banner CTA Label
                              </label>
                              <input
                                type="text"
                                value={formData.ctaLabel}
                                onChange={(event) =>
                                  setFormData((current) => ({
                                    ...current,
                                    ctaLabel: event.target.value,
                                  }))
                                }
                                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-[#1F3A34] bg-white"
                                placeholder="Learn more"
                              />
                              <p className="mt-1 text-[11px] leading-relaxed text-gray-500">
                                This labels the action on the poster itself. The Menu category action always shows Visit Us.
                              </p>
                            </div>
                            <div>
                              <label className="block text-xs font-medium text-gray-500 mb-1">
                                {formData.actionType === "email"
                                  ? "Email Address"
                                  : "HTTPS Website"}
                              </label>
                              <input
                                type={
                                  formData.actionType === "email"
                                    ? "email"
                                    : "url"
                                }
                                value={formData.actionValue}
                                onChange={(event) =>
                                  setFormData((current) => ({
                                    ...current,
                                    actionValue: event.target.value,
                                  }))
                                }
                                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-[#1F3A34] bg-white"
                                placeholder={
                                  formData.actionType === "email"
                                    ? "partner@example.com"
                                    : "https://partner.example.com"
                                }
                                required
                              />
                            </div>
                          </div>
                        )}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div>
                            <label className="block text-xs font-medium text-gray-500 mb-1">
                              Starts At (optional)
                            </label>
                            <input
                              type="datetime-local"
                              value={formData.startsAt}
                              onChange={(event) =>
                                setFormData((current) => ({
                                  ...current,
                                  startsAt: event.target.value,
                                }))
                              }
                              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-gray-500 mb-1">
                              Ends At (optional)
                            </label>
                            <input
                              type="datetime-local"
                              value={formData.endsAt}
                              onChange={(event) =>
                                setFormData((current) => ({
                                  ...current,
                                  endsAt: event.target.value,
                                }))
                              }
                              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white"
                            />
                          </div>
                        </div>
                      </div>
                    )}

                    {formData.bannerType === "social" && (
                      <div className="space-y-4 rounded-xl border border-[#E5D7EE] bg-[#FCF8FF] p-4">
                        <div>
                          <p className="text-sm font-semibold text-gray-900">
                            Social and entertainment destination
                          </p>
                          <p className="mt-1 text-xs leading-relaxed text-gray-500">
                            Link customers to Instagram, X, YouTube, Spotify,
                            TikTok, or any other HTTPS social or entertainment
                            page.
                          </p>
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-gray-500 mb-1">
                            Destination URL
                          </label>
                          <input
                            type="url"
                            value={formData.actionValue}
                            onChange={(event) =>
                              setFormData((current) => ({
                                ...current,
                                actionType: "external_url",
                                actionValue: event.target.value,
                              }))
                            }
                            className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-[#1F3A34] bg-white"
                            placeholder="https://www.instagram.com/..."
                            required
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-gray-500 mb-1">
                            Button Label
                          </label>
                          <input
                            type="text"
                            value={formData.ctaLabel}
                            onChange={(event) =>
                              setFormData((current) => ({
                                ...current,
                                ctaLabel: event.target.value,
                              }))
                            }
                            className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-[#1F3A34] bg-white"
                            placeholder="Open link"
                          />
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div>
                            <label className="block text-xs font-medium text-gray-500 mb-1">
                              Starts At (optional)
                            </label>
                            <input
                              type="datetime-local"
                              value={formData.startsAt}
                              onChange={(event) =>
                                setFormData((current) => ({
                                  ...current,
                                  startsAt: event.target.value,
                                }))
                              }
                              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-gray-500 mb-1">
                              Ends At (optional)
                            </label>
                            <input
                              type="datetime-local"
                              value={formData.endsAt}
                              onChange={(event) =>
                                setFormData((current) => ({
                                  ...current,
                                  endsAt: event.target.value,
                                }))
                              }
                              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white"
                            />
                          </div>
                        </div>
                      </div>
                    )}

                    {formData.bannerType === "general" && (
                      <div>
                        <label className="block text-xs font-medium text-gray-500 mb-1">
                          Route on Click
                        </label>
                        <div className="relative">
                          <select
                            value={formData.destinationType}
                            onChange={(event) => {
                              const destinationType = event.target.value;
                              setFormData((current) => ({
                                ...current,
                                destinationType,
                                bannerType:
                                  destinationType === "calendar"
                                    ? "event"
                                    : current.bannerType,
                              }));
                            }}
                            className="peer appearance-none w-full border border-gray-200 rounded-lg px-3 py-2 pr-10 text-sm outline-none focus:border-[#1F3A34] bg-white"
                          >
                            <option value="menu">Menu</option>
                            <option value="reward_section">
                              Reward section
                            </option>
                            <option value="calendar">Calendar</option>
                          </select>
                          <ChevronDown
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 pointer-events-none"
                            size={16}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                <div className="pt-4 mt-2 border-t border-gray-100 flex items-center justify-end gap-2.5">
                  <button
                    type="button"
                    onClick={closeModal}
                    className="px-4 py-2 rounded-xl border border-gray-300 text-xs font-bold text-gray-700 bg-white hover:bg-gray-50 transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-5 py-2 rounded-xl bg-[#2E5E58] text-white text-xs font-bold hover:bg-[#1F4B43] transition-colors disabled:opacity-60 disabled:cursor-not-allowed shadow-xs cursor-pointer"
                  >
                    {saving
                      ? "Saving..."
                      : editingBanner
                        ? "Save Changes"
                        : "Create Poster"}
                  </button>
                </div>
              </form>
            </div>
          </div>,
          document.body,
        )}

      {!isModalOpen && error && (
        <div
          role="alert"
          className="fixed top-5 left-1/2 z-[100000] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 shadow-lg"
        >
          {error}
        </div>
      )}
    </div>
  );
};

export default Marketing;
