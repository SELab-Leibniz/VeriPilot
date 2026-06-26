#!/usr/bin/env node
// ir-coverage.js - deterministic IR product-readiness coverage checker.
// Exit 0 = selected profile coverage is satisfied, 1 = required coverage gaps.
const fs = require("fs");
const path = require("path");

const HELP = `ir-coverage.js - IR product-readiness coverage checker
  node lib/ir-coverage.js <IR.md|req-dir> [--profile generic|commerce-local|auto] [--style none|delivery] [--target <IR.md>] [--json]

Checks whether an IR.md contains the product, interaction, data, permission,
non-functional, acceptance, and technical-readiness coverage expected by the
selected app archetype. This is a deterministic guardrail for IR_generation_loop;
it does not replace user review or the later plan_loop.`;

const [,, inputPath, ...rest] = process.argv;
if (!inputPath || inputPath === "--help" || inputPath === "-h") {
  console.log(HELP);
  process.exit(0);
}

function arg(name, fallback = null) {
  const i = rest.indexOf(name);
  return i >= 0 && rest[i + 1] && !String(rest[i + 1]).startsWith("--") ? rest[i + 1] : fallback;
}
function hasFlag(name) { return rest.includes(name); }
function readUtf8(file) {
  return fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
}
function resolveIr(p) {
  const st = fs.statSync(p);
  return st.isDirectory() ? path.join(p, "IR.md") : p;
}
function re(source) {
  return new RegExp(source, "im");
}
function any(text, patterns) {
  return patterns.some(pattern => re(pattern).test(text));
}

const GENERIC = [
  {
    id: "product_positioning",
    label: "Product positioning",
    required: true,
    patterns: ["Product Positioning", "产品定位", "產品定位", "\\bpositioning\\b"]
  },
  {
    id: "target_users",
    label: "Target users",
    required: true,
    patterns: ["Target Users?", "目标用户", "目標用戶", "\\buser segment\\b"]
  },
  {
    id: "value_proposition",
    label: "Value proposition",
    required: true,
    patterns: ["Value Proposition", "核心价值", "核心價值", "\\bvalue prop"]
  },
  {
    id: "roles_permissions",
    label: "Roles and permissions",
    required: true,
    patterns: ["Guest", "Registered User", "User Roles?", "用户角色", "用戶角色", "权限范围", "權限範圍"]
  },
  {
    id: "privacy_runtime_permissions",
    label: "Privacy and runtime permission triggers",
    required: true,
    patterns: ["Privacy", "Runtime Permissions?", "permission trigger", "隐私权限", "隱私權限", "触发场景", "觸發場景"]
  },
  {
    id: "user_journeys",
    label: "User journeys and stories",
    required: true,
    patterns: ["User Stor(y|ies)", "User Journeys?", "用户旅程", "用戶旅程", "用户故事", "用戶故事"]
  },
  {
    id: "information_architecture",
    label: "Information architecture and navigation",
    required: true,
    patterns: ["Information Architecture", "Page Structure", "Navigation", "信息架构", "資訊架構", "页面结构", "頁面結構", "跳转关系", "跳轉關係"]
  },
  {
    id: "data_interfaces",
    label: "Data, interfaces, and fallback",
    required: true,
    patterns: ["Local Storage", "Network API", "Interfaces?", "fallback", "mock", "本地存储", "本地存儲", "网络接口", "網路接口", "降级"]
  },
  {
    id: "permission_matrix",
    label: "Declarative and runtime permission matrix",
    required: true,
    patterns: ["Declarative Permissions?", "Runtime Permissions?", "module\\.json5", "声明式权限", "聲明式權限", "运行时权限", "運行時權限"]
  },
  {
    id: "external_configuration",
    label: "External configuration and degraded behavior",
    required: true,
    patterns: ["External Configuration", "Prerequisites", "AGC", "API Key", "Client ID", "前置依赖", "前置依賴", "未配置"]
  },
  {
    id: "non_functional",
    label: "Non-functional requirements",
    required: true,
    patterns: ["Non-Functional", "Performance", "Security", "Accessibility", "Compatibility", "非功能", "性能", "安全", "无障碍", "無障礙", "兼容"]
  },
  {
    id: "acceptance_criteria",
    label: "Acceptance criteria",
    required: true,
    patterns: ["Acceptance Criteria", "\\[ \\]", "验收标准", "驗收標準"]
  },
  {
    id: "technical_kit_notes",
    label: "Technical implementation notes and Kit checklist",
    required: true,
    patterns: ["Kit Usage Checklist", "Kit使用清单", "Kit 使用清单", "Technical Implementation", "关键技术", "關鍵技術"]
  }
];

const COMMERCE_LOCAL = [
  {
    id: "home_product_list",
    label: "Home product or service list",
    required: true,
    patterns: ["Product List", "Service List", "商品列表", "商品展示", "服务列表", "服務列表"]
  },
  {
    id: "search_scan_voice",
    label: "Search, scan, or voice discovery",
    required: true,
    patterns: ["Search", "scan", "voice", "扫码", "掃碼", "语音", "語音", "搜索"]
  },
  {
    id: "browse_history",
    label: "Browse history or recent items",
    required: true,
    patterns: ["Browse History", "Recent Items", "浏览历史", "瀏覽歷史"]
  },
  {
    id: "store_map",
    label: "Nearby store map or location view",
    required: true,
    patterns: ["Store Map", "Nearby Store", "Map", "门店地图", "門店地圖", "附近门店", "附近門店"]
  },
  {
    id: "product_detail",
    label: "Product detail with image, price, and description",
    required: true,
    patterns: ["Product Detail", "Detail Page", "price", "description", "商品详情", "商品詳情", "价格", "價格", "描述"]
  },
  {
    id: "favorite",
    label: "Favorite or collection state",
    required: true,
    patterns: ["Favorite", "Collection", "收藏"]
  },
  {
    id: "purchase_order",
    label: "Purchase, appointment, or order flow",
    required: true,
    patterns: ["Purchase", "Buy Now", "Order", "Appointment", "购买", "購買", "下单", "下單", "订单", "訂單", "预约", "預約"]
  },
  {
    id: "delivery_address",
    label: "Delivery or service address",
    required: true,
    patterns: ["Delivery", "Address", "Shipping", "配送", "送货", "送貨", "收货地址", "收貨地址"]
  },
  {
    id: "notification_calendar",
    label: "Notification or calendar reminder",
    required: true,
    patterns: ["Notification", "Calendar", "Reminder", "通知", "日历", "日曆", "提醒"]
  },
  {
    id: "payment_security",
    label: "Payment security or secure credential handling",
    required: true,
    patterns: ["Payment Password", "Biometric", "AES", "Asset", "Secure Pay", "支付密码", "支付密碼", "生物认证", "生物認證", "加密"]
  },
  {
    id: "share_contacts_media",
    label: "Share, contacts, or photo review service entries",
    required: true,
    patterns: ["Share", "Contacts", "Photo Review", "Photo Picker", "Review Image", "分享", "通讯录", "通訊錄", "晒图", "曬圖", "图片选择", "圖片選擇"]
  },
  {
    id: "storage_network_fallback",
    label: "Local storage, network API, and fallback",
    required: true,
    patterns: ["Preferences", "Local Storage", "Network API", "fallback", "mock", "本地存储", "网络接口", "降级策略", "缓存"]
  },
  {
    id: "commerce_permissions",
    label: "Commerce-sensitive permissions",
    required: true,
    patterns: ["Location Permission", "Notification Permission", "Calendar Permission", "Microphone", "位置权限", "通知权限", "日历", "日曆", "麦克风", "麥克風"]
  },
  {
    id: "commerce_kits",
    label: "Commerce-local Kit coverage",
    required: true,
    patterns: ["account-kit", "map-kit", "location-kit", "notification-kit", "calendar-kit", "scan-kit", "share-kit", "contacts-kit", "asset-store-kit"]
  },
  {
    id: "accessibility",
    label: "Accessibility details",
    required: true,
    patterns: ["Accessibility", "accessibilityText", "alt text", "screen reader", "无障碍", "無障礙", "屏幕朗读"]
  }
];

const DELIVERY_STYLE = [
  {
    id: "roles_privacy_table_shape",
    label: "Roles section uses role rows and privacy trigger table",
    required: true,
    test: text => {
      const roleRows = /\|\s*(角色|Role)\s*\|\s*(描述|Description)\s*\|\s*(权限范围|權限範圍|Permission|Permissions)/i.test(text);
      const privacyRows = /\|\s*(权限|權限|Permission)\s*\|\s*(触发场景|觸發場景|申请时机|申請時機|Trigger)\s*\|\s*(用途说明|用途說明|用途|Purpose|拒绝处理|拒絕處理)/i.test(text);
      return roleRows && privacyRows;
    }
  },
  {
    id: "functional_nested_requirements",
    label: "Functional requirements use journey subsections and requirement tables",
    required: true,
    test: text => {
      const nestedCount = countMatches(text, /^####\s+3\.\d+\.\d+/gm);
      const requirementTableCount = countMatches(text, /\|\s*(需求|Requirement|步骤|Step|方式|Method|功能|Feature)\s*\|\s*(描述|Description|入口|Entry)\s*\|/gim);
      const userStoryCount = countMatches(text, /(用户故事|用戶故事|User Story)/gi);
      return userStoryCount >= 3 && (nestedCount >= 3 || requirementTableCount >= 6);
    }
  },
  {
    id: "information_architecture_subsections",
    label: "Information architecture has page structure and navigation relationship subsections",
    required: true,
    test: text => /###\s*4\.1\s+.*(页面结构|頁面結構|Page Structure)/i.test(text)
      && /###\s*4\.2\s+.*(跳转关系|跳轉關係|页面跳转|頁面跳轉|Navigation|Flow)/i.test(text)
  },
  {
    id: "acceptance_grouped_checklists",
    label: "Acceptance criteria use grouped checkbox lists by journey",
    required: true,
    test: text => {
      const section = sectionText(text, "九");
      return countMatches(section, /^###\s*9\.\d+\s+/gm) >= 3
        && countMatches(section, /^\s*-\s+\[[ xX]\]\s+/gm) >= 8
        && !/^\s*\|\s*#\s*\|\s*(验收点|驗收點|Acceptance)/m.test(section);
    }
  },
  {
    id: "nonfunctional_structured_tables",
    label: "Non-functional requirements are split into measurable tables",
    required: true,
    test: text => {
      const section = sectionText(text, "八");
      return /###\s*8\.1\s+.*(性能|Performance)/i.test(section)
        && /###\s*8\.2\s+.*(无障碍|無障礙|Accessibility|安全|Security)/i.test(section)
        && countMatches(section, /^\s*\|.+\|.+\|\s*$/gm) >= 8;
    }
  },
  {
    id: "technical_kit_table_shape",
    label: "Technical notes use feature-to-kit-to-file table with canonical kit ids",
    required: true,
    test: text => {
      const section = sectionText(text, "十");
      return /\|\s*(功能|Feature)\s*\|\s*(使用\s*Kit|Kit)\s*\|\s*(代码文件|程式碼檔案|Code File|File)/i.test(section)
        && /account-kit/i.test(section)
        && /map-kit/i.test(section)
        && /location-kit/i.test(section);
    }
  }
];

function inferProfile(text) {
  const commerceHits = ["flower", "shop", "store", "commerce", "product", "order", "delivery", "鲜花", "花店", "商品", "订单", "配送", "门店"]
    .filter(term => text.toLowerCase().includes(term.toLowerCase())).length;
  return commerceHits >= 2 ? "commerce-local" : "generic";
}
function criteriaFor(profile) {
  if (profile === "commerce-local") return GENERIC.concat(COMMERCE_LOCAL);
  return GENERIC;
}
function countMatches(text, regex) {
  return Array.from(String(text || "").matchAll(regex)).length;
}
function sectionText(text, chineseNumber) {
  const escaped = String(chineseNumber).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const input = String(text || "");
  const start = input.search(new RegExp(`^##\\s+${escaped}、`, "m"));
  if (start < 0) return "";
  const rest = input.slice(start);
  const next = rest.slice(1).search(/\n##\s+[一二三四五六七八九十]+、/m);
  return next >= 0 ? rest.slice(0, next + 1) : rest;
}
function styleChecksFor(style) {
  if (style === "delivery") return DELIVERY_STYLE;
  return [];
}
function checkStyle(text, style) {
  const checks = styleChecksFor(style).map(item => ({
    id: item.id,
    label: item.label,
    required: item.required,
    present: item.test(text)
  }));
  const missing = checks.filter(item => item.required && !item.present);
  return {
    style,
    ok: missing.length === 0,
    present_count: checks.length - missing.length,
    total_count: checks.length,
    missing,
    checks
  };
}
function cover(file, requestedProfile, style = "none") {
  const text = readUtf8(file);
  const profile = requestedProfile === "auto" ? inferProfile(text) : requestedProfile;
  const checks = criteriaFor(profile).map(item => ({
    id: item.id,
    label: item.label,
    required: item.required,
    present: any(text, item.patterns)
  }));
  const missing = checks.filter(item => item.required && !item.present);
  const content = {
    file,
    profile,
    ok: missing.length === 0,
    score: checks.length ? Number(((checks.length - missing.length) / checks.length).toFixed(3)) : 1,
    present_count: checks.length - missing.length,
    total_count: checks.length,
    missing,
    checks
  };
  const styleResult = checkStyle(text, style);
  content.style = styleResult;
  content.ok = content.ok && styleResult.ok;
  return content;
}

try {
  const file = resolveIr(inputPath);
  const requestedProfile = String(arg("--profile", "auto")).toLowerCase();
  const style = String(arg("--style", "none")).toLowerCase();
  const result = {
    schema_version: "veripilot.ir_coverage.v1",
    generated_at: new Date().toISOString(),
    source: cover(file, requestedProfile, style)
  };
  const target = arg("--target", null);
  if (target) result.target = cover(resolveIr(target), requestedProfile, style);

  if (hasFlag("--json")) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    const s = result.source;
    console.log(`IR coverage: ${s.ok ? "PASS" : "FAIL"} (${s.present_count}/${s.total_count}, profile=${s.profile})`);
    if (s.style.total_count) console.log(`IR style: ${s.style.ok ? "PASS" : "FAIL"} (${s.style.present_count}/${s.style.total_count}, style=${s.style.style})`);
    console.log(`Source: ${s.file}`);
    if (s.missing.length) {
      console.log("Missing:");
      for (const item of s.missing) console.log(`- ${item.id}: ${item.label}`);
    }
    if (s.style.missing.length) {
      console.log("Style missing:");
      for (const item of s.style.missing) console.log(`- ${item.id}: ${item.label}`);
    }
    if (result.target) {
      const t = result.target;
      console.log(`Target coverage: ${t.ok ? "PASS" : "FAIL"} (${t.present_count}/${t.total_count}, profile=${t.profile})`);
      if (t.style.total_count) console.log(`Target style: ${t.style.ok ? "PASS" : "FAIL"} (${t.style.present_count}/${t.style.total_count}, style=${t.style.style})`);
      if (t.missing.length) {
        console.log("Target missing:");
        for (const item of t.missing) console.log(`- ${item.id}: ${item.label}`);
      }
      if (t.style.missing.length) {
        console.log("Target style missing:");
        for (const item of t.style.missing) console.log(`- ${item.id}: ${item.label}`);
      }
    }
  }
  process.exit(result.source.ok ? 0 : 1);
} catch (err) {
  console.error(`ir-coverage: ${err.message}`);
  process.exit(1);
}
