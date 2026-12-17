void((() => {
    if (window.__bomSmartFill?.destroy) window.__bomSmartFill.destroy();
    const APP_VERSION = "v1.4.3";
    const STORAGE_KEY = "bomCopilot.v1.1.lastInput";
    const dayFields = ["saturday", "sunday", "monday", "tuesday", "wednesday", "thursday", "friday"];
    const dayByIndex = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
    const state = {
      cache: {
        engLists: new Map(),
        lookups: new Map(),
        locations: new Map(),
      },
      backup: null,
      undoStack: [],
      weekSnapshots: new Map(),
      systemErrors: [],
      addedCount: 0,
      myEng: { loadedAt: 0 },
      clipboardTimer: null,
      focusHandler: null,
      visibilityHandler: null,
      activityHandler: null,
      documentPasteHandler: null,
      clipboardBusy: false,
      lastClipboardPollAt: 0,
    };
    const textOf = (el) => (el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    function isVisible(el) {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    }

    function visible(selector, root = document) {
      return [...root.querySelectorAll(selector)].filter(isVisible);
    }

    function normalizeHeader(value) {
      return String(value || "").trim().toLowerCase().replace(/[\s_\-:/()]+/g, "");
    }

    function normalizeTimeType(value) {
      const raw = String(value || "").trim();
      const key = raw.toLowerCase().replace(/[\s_\-\/]+/g, "");
      if (!raw) return "01";
      if (raw === "1" || raw === "01" || /^regular/.test(key)) return "01";
      if (raw === "2" || raw === "02" || key === "overtime" || key === "overtimeothertime") return "03";
      if (raw === "3" || raw === "03" || key.includes("other")) return "03";
      return raw;
    }

    function normalizeType(value) {
      const raw = String(value || "").trim();
      const key = raw.toLowerCase().replace(/[\s_\-]+/g, "");
      if (!raw) return "C";
      if (raw === "C" || key === "chargeable") return "C";
      if (raw === "P" || key === "authorizedproject" || key === "authorisedproject") return "P";
      if (raw === "N" || key === "nonchargeable") return "N";
      return raw;
    }

    function normalizeLoc1(value) {
      const raw = String(value || "").trim();
      if (!raw) return "";
      if (/mainland\s*china/i.test(raw) || /^china$/i.test(raw)) return "CHN";
      if (/hong\s*kong/i.test(raw)) return "HKG";
      return raw.toUpperCase();
    }

    function dayFromText(value) {
      const raw = String(value || "").trim().toLowerCase();
      if (/^(sat|saturday)/.test(raw)) return "saturday";
      if (/^(sun|sunday)/.test(raw)) return "sunday";
      if (/^(mon|monday)/.test(raw)) return "monday";
      if (/^(tue|tues|tuesday)/.test(raw)) return "tuesday";
      if (/^(wed|wednesday)/.test(raw)) return "wednesday";
      if (/^(thu|thur|thurs|thursday)/.test(raw)) return "thursday";
      if (/^(fri|friday)/.test(raw)) return "friday";
      const parsed = Date.parse(value);
      return Number.isNaN(parsed) ? null : dayByIndex[new Date(parsed).getDay()];
    }

    function parseNumber(value) {
      if (value == null || value === "") return 0;
      const match = String(value).match(/-?\d+(?:\.\d+)?/);
      if (!match) return 0;
      const n = Number(match[0]);
      return Number.isFinite(n) ? n : 0;
    }

    function projectCodeFrom(value) {
      return String(value || "").match(/\d{6,}/)?.[0] || "";
    }

    function normalizeActivity(value) {
      const raw = String(value || "").trim();
      if (/^\d+$/.test(raw) && raw.length < 4) return raw.padStart(4, "0");
      return raw;
    }

    function isTimeTypeCode(value) {
      return String(value || "").trim() !== "" && ["01", "02", "03"].includes(normalizeTimeType(value));
    }

    function isTypeCode(value) {
      return String(value || "").trim() !== "" && ["C", "P", "N"].includes(normalizeType(value));
    }

    function looksLikeFullTemplateRow(row) {
      return isTimeTypeCode(row[0]) && isTypeCode(row[1]) && Boolean(projectCodeFrom(row[2]) || row[2]);
    }

    function splitLine(line) {
      return line.includes("\t") ? line.split("\t") : line.split(",");
    }

    function escapeHtml(value) {
      return String(value ?? "").replace(/[&<>"']/g, (char) => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      } [char]));
    }

    function ensureFlashStyle() {
      if (document.getElementById("bom-flash-style")) return;
      const style = document.createElement("style");
      style.id = "bom-flash-style";
      style.textContent = `
        @keyframes bomFlashRow { 0% { background-color: rgba(8,127,116,.38); } 45% { background-color: rgba(8,127,116,.18); } 100% { background-color: transparent; } }
        .bom-flash-row, .bom-flash-row td { animation: bomFlashRow 1.9s ease; }
        @keyframes bomFlashWrap { 0% { box-shadow: 0 0 0 3px rgba(8,127,116,.55); } 60% { box-shadow: 0 0 0 8px rgba(8,127,116,.18); } 100% { box-shadow: 0 0 0 0 rgba(8,127,116,0); } }
        .bom-flash-wrap { animation: bomFlashWrap 1.6s ease; }
        @keyframes bomToastIn { from { opacity: 0; transform: translate(-50%, 12px); } to { opacity: 1; transform: translate(-50%, 0); } }
        #bom-copilot-toast { position: fixed; left: 50%; bottom: 28px; transform: translate(-50%, 0); z-index: 2147483646; max-width: min(560px, 90vw); padding: 10px 16px; border-radius: 12px; background: rgba(6,106,97,.96); color: #fff; font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif; box-shadow: 0 14px 34px rgba(16,24,40,.28); animation: bomToastIn .22s ease; pointer-events: none; }
      `;
      document.head.appendChild(style);
    }

    function showPageToast(text, ms = 4200) {
      try {
        ensureFlashStyle();
        let toast = document.getElementById("bom-copilot-toast");
        if (!toast) {
          toast = document.createElement("div");
          toast.id = "bom-copilot-toast";
          document.body.appendChild(toast);
        }
        toast.textContent = String(text || "");
        toast.style.display = "block";
        clearTimeout(showPageToast.timer);
        showPageToast.timer = setTimeout(() => {
          if (toast) toast.style.display = "none";
        }, ms);
      } catch {}
    }

    function flashTimRows(rows) {
      try {
        const want = new Set(Array.isArray(rows) ? rows.filter(Boolean) : []);
        if (!want.size) return false;
        ensureFlashStyle();
        const hits = [];
        const seen = new Set();
        document.querySelectorAll("#app *").forEach((el) => {
          const vm = el.__vue__;
          if (!vm || seen.has(vm)) return;
          seen.add(vm);
          const data = vm.$data || {};
          const props = vm.$props || {};
          const row = props.row && typeof props.row === "object" ? props.row : data.row && typeof data.row === "object" ? data.row : null;
          if (row && want.has(row)) hits.push(el);
        });
        hits.slice(0, 80).forEach((el) => {
          el.classList.remove("bom-flash-row");
          void el.offsetWidth;
          el.classList.add("bom-flash-row");
          setTimeout(() => el.classList.remove("bom-flash-row"), 2100);
        });
        if (!hits.length) {
          const table = document.querySelector("#app table");
          if (table) {
            table.classList.remove("bom-flash-wrap");
            void table.offsetWidth;
            table.classList.add("bom-flash-wrap");
            setTimeout(() => table.classList.remove("bom-flash-wrap"), 1800);
          }
        }
        return hits.length > 0;
      } catch {
        return false;
      }
    }

    function assetUrl(fileName) {
      const script = document.currentScript || document.querySelector("script[data-timesheet-copilot]");
      return script?.src ? new URL(fileName, script.src).href : "";
    }

    function tokenHeaders() {
      const headers = {
        "Content-Type": "application/json"
      };
      const token = sessionStorage.getItem("ACCESS_TOKEN") || localStorage.getItem("ACCESS_TOKEN");
      if (token) headers.Authorization = /^Bearer\s/i.test(token) ? token : `Bearer ${token}`;
      const xApp = sessionStorage.getItem("X-App") || localStorage.getItem("X-App");
      if (xApp) headers["X-App"] = xApp;
      return headers;
    }
    async function apiJson(url, options = {}) {
      const method = options.method || "GET";
      const timeoutMs = options.timeoutMs || 20000;
      const headers = tokenHeaders();
      const payload = options.body == null ? null : JSON.stringify(options.body);
      const sendOnce = () => new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open(method, url, true);
        xhr.withCredentials = true;
        xhr.timeout = timeoutMs;
        Object.keys(headers).forEach((name) => {
          try {
            xhr.setRequestHeader(name, headers[name]);
          } catch {}
        });
        xhr.onload = () => resolve({
          status: xhr.status,
          text: xhr.responseText || ""
        });
        xhr.onerror = () => reject(new Error("Failed to fetch"));
        xhr.ontimeout = () => reject(Object.assign(new Error("timeout"), {
          name: "TimeoutError"
        }));
        xhr.onabort = () => reject(Object.assign(new Error("aborted"), {
          name: "AbortError"
        }));
        xhr.send(payload);
      });
      let status = 0;
      let text = "";
      let lastError = null;
      // TIM 网关偶发掐断连接，网络错误自动重试一次（全部接口均为只读，重试无副作用）
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const result = await sendOnce();
          status = result.status;
          text = result.text;
          lastError = null;
          break;
        } catch (error) {
          lastError = error;
          if (error && error.name && error.name !== "Error") break;
          if (attempt === 0) await new Promise((done) => setTimeout(done, 400));
        }
      }
      if (lastError) {
        console.warn("[TIM Copilot] 请求未成功", method, url, lastError);
        if (lastError.name === "TimeoutError") {
          throw new Error(`TIM 接口响应超时（${Math.round(timeoutMs / 1000)}s），请检查网络后重试`);
        }
        if (lastError.name === "AbortError") {
          throw new Error("请求已取消，请重试");
        }
        throw new Error("网络请求未成功，请检查网络后重试");
      }
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        json = {
          code: -1,
          text
        };
      }
      if (status < 200 || status >= 300 || json.code !== 0) {
        const looksHtml = /^\s*</.test(String(text || "").slice(0, 40));
        const detail = looksHtml ?
          `返回了 HTML（HTTP ${status}），接口地址或网关前缀不对` :
          json.msg || status;
        console.warn("[TIM Copilot] 接口返回异常", method, url, status, String(text || "").slice(0, 200));
        throw new Error(`TIM 接口请求失败：${detail}`);
      }
      return json.data;
    }

    function timesheetTable() {
      const tables = visible(".el-table").filter((table) => /Look Up/i.test(textOf(table)) && /Engagement/i.test(textOf(table)));
      return tables[tables.length - 1] || null;
    }

    function currentWeekLabels() {
      const table = timesheetTable();
      const headers = table ? visible(".el-table__header-wrapper th", table).map((th) => textOf(th.querySelector(".cell") || th)) : [];
      const satIndex = headers.findIndex((text) => dayFromText(text) === "saturday");
      if (satIndex >= 0) {
        return dayFields.map((day, index) => ({
          day,
          label: headers[satIndex + index] || day
        }));
      }
      return dayFields.map((day) => ({
        day,
        label: day
      }));
    }

    function findTimesheetVm() {
      const roots = [...visible("#app, .app-main, body").map((el) => el.__vue__), ...Array.from(document.querySelectorAll("*")).map((el) => el.__vue__), ].filter(Boolean);
      const seen = new WeakSet();
      let found = null;
      let foundScore = 0;

      function score(vm) {
        const data = vm.$data || {};
        const hasTableData = Object.prototype.hasOwnProperty.call(data, "tableData");
        if (!Array.isArray(data.tableData) && !hasTableData && !Array.isArray(data.oldTableData)) return 0;
        let value = Array.isArray(data.tableData) ? 10 : 5;
        if (Array.isArray(data.oldTableData)) value += 20;
        if ("timesheetId" in data || data.timesheetId) value += 15;
        if ("tableOption" in data || "tablePage" in data) value += 10;
        if (Array.isArray(data.tableData) && data.tableData.some((row) => row && typeof row === "object" && ("engCode" in row || "timeType" in row))) value += 30;
        const name = String(vm.$options?.name || vm.$options?._componentTag || "").toLowerCase();
        if (name.includes("timesheet") || name.includes("time-sheet")) value += 15;
        return value;
      }

      function visit(vm) {
        if (!vm || seen.has(vm)) return;
        seen.add(vm);
        const value = score(vm);
        if (value > foundScore) {
          found = vm;
          foundScore = value;
        }(vm.$children || []).forEach(visit);
      }
      roots.forEach(visit);
      if (!found) throw new Error("Cannot find BOM timesheet Vue model.");
      return found;
    }

    function modelDefaults() {
      let vm = null;
      try { vm = findTimesheetVm(); } catch {}
      const rows = (vm && vm.$data.tableData) || [];
      const oldRows = (vm && vm.$data.oldTableData) || [];
      const source = rows.find((row) => row && (row.loc1 || row.loc2 || row.cityData)) || oldRows.find((row) => row && (row.loc1 || row.loc2 || row.cityData)) || {};
      return {
        loc1: normalizeLoc1(source.loc1 || "CHN"),
        loc2: source.loc2 || "CHANGSHA",
        cityData: Array.isArray(source.cityData) ? source.cityData : [],
      };
    }

    function parseExcel(text) {
      const rows = String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter((line) => line.trim()).map((line) => splitLine(line).map((cell) => cell.trim()));
      if (!rows.length) return [];
      const headers = rows[0].map(normalizeHeader);
      const hasHeader = headers.some((header) => /timetype|^type$|engcode|engagement|project|activity|loc1|loc2|description|desc|thu|fri|mon|tue|wed|sat|sun|transactiondate|chargehours|weekend/.test(header));
      const dataRows = hasHeader ? rows.slice(1) : rows;
      const findCol = (patterns) => headers.findIndex((header) => patterns.some((pattern) => pattern.test(header)));
      const noHeaderFullTemplate = !hasHeader && dataRows.some(looksLikeFullTemplateRow);
      const col = hasHeader ? {
        timeType: findCol([/^timetype$/, /^time$/]),
        type: findCol([/^type$/, /^engtype$/, /^engagementtype$/]),
        engCode: findCol([/^engcode$/, /^engagement$/, /^engagementcode$/, /^project$/, /^projectcode$/]),
        activity: findCol([/^activity$/, /^activitycode$/, /^act$/, /^engagementactivitycode$/]),
        description: findCol([/^description$/, /^desc$/, /^remark$/, /^comment$/, /^chargedescription$/]),
        loc1: findCol([/^loc1$/, /^country$/, /^countrycode$/, /^location1$/]),
        loc2: findCol([/^loc2$/, /^city$/, /^location2$/, /^worklocation$/, /^worklocationcode$/, /^office$/]),
        weekEnd: findCol([/^weekend$/, /^weekending$/, /^weekenddate$/, /^transactioncycledate$/, /^cycleweek$/]),
        date: findCol([/^transactiondate$/, /^charge date$/, /^date$/]),
        chargeHours: findCol([/^chargehours$/, /^hours$/]),
        amendStatus: findCol([/^amendstatusdesc$/, /^amendstatus$/]),
      } : noHeaderFullTemplate ? {
        timeType: 0,
        type: 1,
        engCode: 2,
        activity: 3,
        description: 4,
        loc1: 5,
        loc2: 6,
        weekEnd: -1,
        date: -1,
        chargeHours: -1,
        amendStatus: -1,
      } : {
        timeType: -1,
        type: -1,
        engCode: 0,
        activity: 1,
        description: 2,
        loc1: 3,
        loc2: 4,
        weekEnd: -1,
        date: -1,
        chargeHours: -1,
        amendStatus: -1,
      };
      const dayCols = hasHeader ? headers.map((header, index) => ({
        day: dayFromText(header),
        index
      })).filter((item) => item.day) : dayFields.map((day, index) => ({
        day,
        index: (noHeaderFullTemplate ? 7 : 5) + index
      }));
      const defaults = modelDefaults();
      return dataRows.map((row, index) => {
        const rawTimeType = String(row[col.timeType] || "").trim();
        const entry = {
          sourceIndex: index + 1,
          timeType: normalizeTimeType(rawTimeType),
          legacyTimeType: /^(2|02)$/.test(rawTimeType) || /^over\s*time$/i.test(rawTimeType),
          type: normalizeType(row[col.type]),
          engCode: projectCodeFrom(row[col.engCode]) || row[col.engCode] || "",
          activity: normalizeActivity(row[col.activity]),
          description: row[col.description] || "",
          loc1: normalizeLoc1(row[col.loc1] || defaults.loc1),
          loc2: row[col.loc2] || defaults.loc2,
          weekEnd: isoDate(row[col.weekEnd]),
          hoursByDay: Object.fromEntries(dayFields.map((day) => [day, 0])),
        };
        dayCols.forEach(({
          day,
          index: dayIndex
        }) => {
          entry.hoursByDay[day] = parseNumber(row[dayIndex]);
        });
        return entry;
      }).filter((entry) => entry.engCode || Object.values(entry.hoursByDay).some(Boolean));
    }

    function pad2(value) {
      return String(value).padStart(2, "0");
    }

    function isoDate(value) {
      if (!value) return "";
      if (value instanceof Date) {
        return `${value.getFullYear()}-${pad2(value.getMonth() + 1)}-${pad2(value.getDate())}`;
      }
      const raw = String(value).trim();
      if (!raw) return "";
      let match = raw.match(/^(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})/);
      if (match) return `${match[1]}-${pad2(match[2])}-${pad2(match[3])}`;
      match = raw.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})/);
      if (match) return `${match[3]}-${pad2(match[1])}-${pad2(match[2])}`;
      const parsed = Date.parse(raw);
      if (Number.isNaN(parsed)) return "";
      const date = new Date(parsed);
      return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
    }

    function weekEndOf(dateIsoValue) {
      if (!dateIsoValue) return "";
      const date = new Date(`${dateIsoValue}T12:00:00`);
      if (Number.isNaN(date.getTime())) return "";
      const add = (5 - date.getDay() + 7) % 7;
      date.setDate(date.getDate() + add);
      return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
    }

    function weekLabel(weekEnd) {
      if (!weekEnd) return "未标注周";
      const end = new Date(`${weekEnd}T12:00:00`);
      if (Number.isNaN(end.getTime())) return weekEnd;
      const start = new Date(end.getTime() - 6 * 86400000);
      const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      return `${months[start.getMonth()]} ${start.getDate()} – ${months[end.getMonth()]} ${end.getDate()}`;
    }

    function pageWeekInfo() {
      try {
        const vm = findTimesheetVm();
        const header = vm.$data.timesheetHeader;
        const headerText = String(typeof header === "string" ? header : (header && header.timesheetHeader) || "").trim();
        const weekEnd = isoDate(headerText) || isoDate(vm.$data.currentWeekEnd) || isoDate(vm.$data.weekEnd);
        return { weekEnd, label: headerText || weekEnd || "当前周" };
      } catch {
        return { weekEnd: "", label: "当前周" };
      }
    }

    function pageDescriptionRule() {
      try {
        const vm = findTimesheetVm();
        const columns = (vm.$data.tableOption && vm.$data.tableOption.column) || [];
        const column = columns.find((item) => item.prop === "description");
        const rule = ((column && column.rules) || []).find((item) => item && item.pattern);
        return rule ? rule.pattern : null;
      } catch {
        return null;
      }
    }

    function featureFlag(name) {
      try {
        return typeof window.S === "function" ? Boolean(window.S([name])) : false;
      } catch {
        return false;
      }
    }

    function splitSheetRows(text) {
      return String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter((line) => line.trim()).map((line) => splitLine(line).map((cell) => cell.trim()));
    }

    function headerIndex(headers, patterns) {
      return headers.findIndex((header) => patterns.some((pattern) => pattern.test(header)));
    }

    function parseDatedSheet(text) {
      const rows = splitSheetRows(text);
      if (!rows.length) return [];
      const headers = rows[0].map(normalizeHeader);
      const col = {
        timeType: headerIndex(headers, [/^timetype$/, /^time$/]),
        type: headerIndex(headers, [/^type$/, /^engtype$/, /^engagementtype$/]),
        engCode: headerIndex(headers, [/^engcode$/, /^engagementcode$/, /^engagement$/]),
        activity: headerIndex(headers, [/^engagementactivitycode$/, /^activity$/, /^activitycode$/]),
        description: headerIndex(headers, [/^chargedescription$/, /^description$/, /^desc$/]),
        date: headerIndex(headers, [/^transactiondate$/, /^date$/]),
        hours: headerIndex(headers, [/^chargehours$/, /^hours$/]),
        weekEnd: headerIndex(headers, [/^transactioncycledate$/, /^weekending$/, /^weekend$/, /^weekenddate$/]),
        amend: headerIndex(headers, [/^amendstatusdesc$/, /^amendstatus$/]),
        loc1: headerIndex(headers, [/^loc1$/, /^country$/, /^countrycode$/]),
        loc2: headerIndex(headers, [/^loc2$/, /^city$/, /^worklocation$/, /^worklocationcode$/, /^office$/]),
      };
      if (col.date < 0 || col.hours < 0 || col.engCode < 0) return [];
      const defaults = modelDefaults();
      const entries = [];
      rows.slice(1).forEach((row, index) => {
        const date = isoDate(row[col.date]);
        const engCode = projectCodeFrom(row[col.engCode]) || row[col.engCode] || "";
        let hours = parseNumber(row[col.hours]);
        if (!date || !engCode || !hours) return;
        const amend = String(row[col.amend] || "");
        if (/transfer\s*out/i.test(amend)) hours = -Math.abs(hours);
        else if (/transfer\s*in/i.test(amend)) hours = Math.abs(hours);
        entries.push({
          sourceIndex: index + 1,
          timeType: normalizeTimeType(row[col.timeType]),
          legacyTimeType: /^(2|02)$/.test(String(row[col.timeType] || "").trim()),
          type: normalizeType(row[col.type]),
          engCode: String(engCode),
          activity: normalizeActivity(row[col.activity]),
          description: row[col.description] || "",
          loc1: normalizeLoc1(row[col.loc1] || defaults.loc1),
          loc2: row[col.loc2] || defaults.loc2,
          weekEnd: isoDate(row[col.weekEnd]) || weekEndOf(date),
          date,
          hours,
        });
      });
      return entries;
    }

    function planKey(item) {
      return [item.timeType, item.type, String(item.engCode || "").trim(), String(item.activity || "").trim(), String(item.description || "").trim(), ].join("|");
    }

    function normDesc(value) {
      return String(value == null ? "" : value).normalize("NFKC").replace(/[\u200B-\u200D\uFEFF]/g, "").replace(/\s+/g, " ").trim();
    }

    function pushUndoSnapshot(table) {
      if (!Array.isArray(table)) return;
      state.undoStack.push(table.map((row) => ({ ...row })));
      if (state.undoStack.length > 20) state.undoStack.shift();
      state.backup = state.undoStack[state.undoStack.length - 1];
    }

    function round1(value) {
      return Math.round(value * 10) / 10;
    }

    function buildPlan(text, descTransform) {
      const dated = parseDatedSheet(text);
      if (dated.length) {
        const weekMap = new Map();
        dated.forEach((item) => {
          if (!weekMap.has(item.weekEnd)) weekMap.set(item.weekEnd, new Map());
          const group = weekMap.get(item.weekEnd);
          const key = planKey(item);
          const rawDescription = String(item.description || "");
          if (!group.has(key)) {
            group.set(key, {
              timeType: item.timeType,
              legacyTimeType: item.legacyTimeType,
              type: item.type,
              engCode: item.engCode,
              activity: item.activity,
              description: rawDescription,
              descriptionFrom: "",
              loc1: item.loc1,
              loc2: item.loc2,
              weekEnd: item.weekEnd,
              netByDay: Object.fromEntries(dayFields.map((day) => [day, 0])),
              sources: [],
            });
          }
          const entry = group.get(key);
          const day = dayByIndex[new Date(`${item.date}T12:00:00`).getDay()];
          entry.netByDay[day] = round1((entry.netByDay[day] || 0) + item.hours);
          entry.sources.push(item.sourceIndex);
        });
        const weeks = [...weekMap.entries()].map(([weekEnd, group]) => {
          const items = [...group.values()].map((item) => {
            const netByDay = Object.fromEntries(dayFields.map((day) => [day, round1(item.netByDay[day] || 0)]));
            const plus = round1(dayFields.reduce((sum, day) => sum + Math.max(0, netByDay[day]), 0));
            const minus = round1(dayFields.reduce((sum, day) => sum + Math.min(0, netByDay[day]), 0));
            const total = round1(plus + minus);
            const changed = descTransform ? descTransform(item.description, { total }) : null;
            return {
              ...item,
              description: changed && changed.description != null ? changed.description : item.description,
              descriptionFrom: changed && changed.from ? changed.from : "",
              netByDay,
              plus,
              minus,
              total,
            };
          }).filter((item) => dayFields.some((day) => Math.abs(item.netByDay[day]) >= 0.05));
          const plus = round1(items.reduce((sum, item) => sum + item.plus, 0));
          const minus = round1(items.reduce((sum, item) => sum + item.minus, 0));
          return {
            weekEnd,
            items,
            plus,
            minus,
            total: round1(plus + minus),
            mode: "target"
          };
        }).filter((week) => week.items.length);
        weeks.sort((a, b) => String(a.weekEnd).localeCompare(String(b.weekEnd)));
        if (!weeks.length) throw new Error("识别到日期和小时列，但每一项按天相加都是 0，没有需要写入的工时。");
        return {
          mode: "target",
          weeks
        };
      }
      const entries = parseExcel(text);
      if (!entries.length) throw new Error("No Excel rows parsed.");
      const hasWeek = entries.some((entry) => entry.weekEnd);
      if (!hasWeek) return {
        mode: "legacy",
        weeks: [],
        entries
      };
      const weekMap = new Map();
      entries.forEach((entry) => {
        if (!weekMap.has(entry.weekEnd)) weekMap.set(entry.weekEnd, []);
        weekMap.get(entry.weekEnd).push(entry);
      });
      const weeks = [...weekMap.entries()].map(([weekEnd, list]) => ({
        weekEnd,
        entries: list,
        total: round1(list.reduce((sum, entry) => sum + totalHours(entry), 0)),
        mode: "absolute"
      }));
      weeks.sort((a, b) => String(a.weekEnd || "9999").localeCompare(String(b.weekEnd || "9999")));
      return {
        mode: "absolute",
        weeks,
        entries
      };
    }

    function weekTsv(entries) {
      const header = ["Time Type", "Type", "EngCode", "Activity", "Description", "Loc1", "Loc2", ...dayFields.map((day) => day.slice(0, 3)), ].join("\t");
      const lines = entries.map((entry) => [entry.timeType, entry.type, entry.engCode, entry.activity, entry.description || "", entry.loc1, entry.loc2, ...dayFields.map((day) => {
        const value = entry.hoursByDay ? entry.hoursByDay[day] : entry.dayDeltas ? Math.max(0, entry.dayDeltas[day] || 0) : 0;
        return value ? String(value) : "";
      }), ].join("\t"));
      return [header, ...lines].join("\n");
    }

    function findRowForPlan(rows, item) {
      const eng = String(item.engCode || "").trim();
      const act = String(item.activity || "").trim();
      const desc = String(item.description || "").trim();
      let candidates = rows.filter((row) => row && !isBlankRow(row) && String(row.engCode || "").trim() === eng && String(row.activity || "").trim() === act);
      if (!candidates.length) return { row: null, ambiguous: false };
      const sameType = candidates.filter((row) => String(row.timeType || "") === String(item.timeType || ""));
      if (sameType.length) candidates = sameType;
      if (desc) {
        const exact = candidates.filter((row) => String(row.description || "").trim() === desc);
        if (exact.length === 1) return { row: exact[0], ambiguous: false };
        if (exact.length > 1) return { row: exact[0], ambiguous: true };
      }
      if (candidates.length === 1) return { row: candidates[0], ambiguous: false };
      return { row: candidates[0], ambiguous: true };
    }

    function pairDescRow(rows, item) {
      const eng = String(item.engCode || "").trim();
      const act = String(item.activity || "").trim();
      const target = normDesc(item.description);
      let pool = rows.filter((row) => row && !isBlankRow(row) && String(row.engCode || "").trim() === eng && String(row.activity || "").trim() === act);
      if (!pool.length) return { row: null, ambiguous: false };
      const sameType = pool.filter((row) => String(row.timeType || "") === String(item.timeType || ""));
      if (sameType.length) pool = sameType;
      const from = normDesc(item.descriptionFrom);
      if (from) {
        const hits = pool.filter((row) => normDesc(row.description) === from);
        if (hits.length === 1) return { row: hits[0], ambiguous: false };
        if (hits.length > 1) return { row: hits[0], ambiguous: true };
      }
      if (target) {
        const exact = pool.filter((row) => normDesc(row.description) === target);
        if (exact.length === 1) return { row: exact[0], ambiguous: false, already: true };
        if (exact.length > 1) return { row: exact[0], ambiguous: true, already: true };
      }
      if (pool.length === 1) return { row: pool[0], ambiguous: false };
      return { row: pool[0], ambiguous: true };
    }

    function rememberWeekSnapshot(rows) {
      try {
        if (!Array.isArray(rows)) return;
        const page = pageWeekInfo();
        const key = page && page.weekEnd ? page.weekEnd : "unknown";
        if (!state.weekSnapshots.has(key)) state.weekSnapshots.set(key, rows.map((row) => ({ ...row })));
      } catch {}
    }

    function pageTableSignature(rows) {
      return (Array.isArray(rows) ? rows : []).map((row) => [row.timeType, row.type, row.engCode, row.activity, row.description].map((value) => String(value == null ? "" : value).trim()).join("|") + "|" + dayFields.map((day) => parseNumber(row[day]).toFixed(1)).join(",")).join(";");
    }

    function forceResetWeek() {
      const vm = findTimesheetVm();
      const page = pageWeekInfo();
      const snapshot = state.weekSnapshots.get(page.weekEnd);
      const others = [...state.weekSnapshots.keys()].filter((key) => key !== page.weekEnd);
      if (!snapshot) {
        return {
          noSnapshot: true,
          week: page.weekEnd,
          others,
        };
      }
      const table = Array.isArray(vm.$data.tableData) ? vm.$data.tableData : [];
      if (pageTableSignature(table) === pageTableSignature(snapshot)) {
        return {
          noop: true,
          week: page.weekEnd,
          rows: snapshot.length,
          others,
        };
      }
      const restored = snapshot.map((row) => ({ ...row }));
      if (vm.$set) vm.$set(vm.$data, "tableData", restored);
      else vm.$data.tableData = restored;
      state.backup = null;
      state.undoStack = [];
      state.addedCount = 0;
      refreshSummary();
      return {
        week: page.weekEnd,
        rows: restored.length,
        others,
      };
    }

    function parseEngCodeList(text) {
      const seen = new Set();
      const codes = [];
      String(text || "").split(/[\s,，;；、]+/).forEach((token) => {
        const raw = String(token || "").trim();
        if (!raw) return;
        let code = "";
        if (/^\d{5,}$/.test(raw)) code = raw;
        else if (/^[A-Za-z][A-Za-z0-9_-]{2,}$/.test(raw)) code = raw.toUpperCase();
        if (!code || seen.has(code)) return;
        seen.add(code);
        codes.push(code);
      });
      return codes.slice(0, 300);
    }

    function findEngagementSearchComp() {
      const dialogs = [...document.querySelectorAll(".el-dialog")];
      for (const dialog of dialogs) {
        const elements = [dialog, ...dialog.querySelectorAll("*")];
        for (const el of elements) {
          const v = el.__vue__;
          if (v && v.$options && v.$options.name === "EngagementSearch" && typeof v.addEngList === "function") return v;
        }
      }
      return null;
    }

    async function ensureEngagementSearchComp() {
      let comp = findEngagementSearchComp();
      if (comp) return comp;
      const vm = findTimesheetVm();
      if (!vm || !vm.$data || vm.$data.engagementSearchDialog === undefined) {
        throw new Error("当前页面不是 TIM 工时页面，无法调用 Add Engagement。");
      }
      vm.$data.engagementSearchDialog = true;
      for (let attempt = 0; attempt < 25; attempt += 1) {
        await sleep(100);
        comp = findEngagementSearchComp();
        if (comp) return comp;
      }
      vm.$data.engagementSearchDialog = false;
      throw new Error("没能打开 TIM 的 Add Engagement 对话框，请在 TIM 里手动点一次 Add Engagement 再试。");
    }

    async function batchAddEngagements(codes, progress) {
      const lists = await Promise.all(["P", "C", "N"].map(async (type) => {
        try {
          return { type, list: await getEngList(type) };
        } catch {
          return { type, list: [] };
        }
      }));
      const byCode = new Map();
      lists.forEach(({ type, list }) => {
        (Array.isArray(list) ? list : []).forEach((item) => {
          const code = String(item && item.engCode || "").trim();
          if (!code) return;
          const key = looseKey(code);
          if (!byCode.has(key)) byCode.set(key, { type, item });
        });
      });
      const resolved = [];
      const unknown = [];
      codes.forEach((code) => {
        const hit = byCode.get(looseKey(code));
        if (hit) resolved.push({ code: String(hit.item.engCode), type: hit.type, item: hit.item });
        else unknown.push(code);
      });
      if (!resolved.length) {
        return { total: codes.length, resolved: [], added: [], failed: [], unknown };
      }
      const vm = findTimesheetVm();
      const comp = await ensureEngagementSearchComp();
      const captured = new Map();
      const origOpen = XMLHttpRequest.prototype.open;
      const origSend = XMLHttpRequest.prototype.send;
      const record = (xhr) => {
        let code = "";
        try {
          code = String(JSON.parse(xhr.__bomCreateBody || "{}").engCode || "");
        } catch {}
        if (!code || captured.has(code)) return;
        let ok = false;
        let msg = "";
        try {
          const data = JSON.parse(xhr.responseText || "{}");
          ok = Number(data.code) === 0;
          msg = String(data.msg || data.message || "");
        } catch {
          msg = "TIM 返回了无法解析的内容";
        }
        captured.set(code, { ok, msg });
      };
      XMLHttpRequest.prototype.open = function (method, url) {
        this.__bomUrl = String(url || "");
        return origOpen.apply(this, arguments);
      };
      XMLHttpRequest.prototype.send = function (body) {
        if (/\/timesheet\/info\/eng\/create/.test(this.__bomUrl || "")) {
          this.__bomCreateBody = typeof body === "string" ? body : "";
          this.addEventListener("loadend", () => record(this));
        }
        return origSend.apply(this, arguments);
      };
      const results = [];
      try {
        for (let index = 0; index < resolved.length; index += 1) {
          const entry = resolved[index];
          if (progress) progress(`正在添加 ${index + 1}/${resolved.length}：${entry.code}`, index, resolved.length);
          const item = entry.item;
          comp.addEngList({
            clientCode: item.clientId || "",
            clientId: item.clientId || "",
            clientName: item.clientName || "",
            cntry: item.cntry || "",
            engCode: String(item.engCode || ""),
            engName: item.engName || "",
            engType: entry.type,
            description: item.engAlias || item.engName || "",
            status: item.status || "",
          });
          const deadline = Date.now() + 2500;
          while (!captured.has(entry.code) && Date.now() < deadline) await sleep(80);
          const hit = captured.get(entry.code);
          results.push({ code: entry.code, ok: hit ? hit.ok : false, msg: hit ? hit.msg : "TIM 没有返回结果，请到 My Engagement 里核对" });
        }
      } finally {
        XMLHttpRequest.prototype.open = origOpen;
        XMLHttpRequest.prototype.send = origSend;
        try {
          if (vm && vm.$data && vm.$data.engagementSearchDialog) vm.$data.engagementSearchDialog = false;
        } catch {}
      }
      return {
        total: codes.length,
        resolved: resolved.map((entry) => entry.code),
        added: results.filter((entry) => entry.ok).map((entry) => entry.code),
        failed: results.filter((entry) => !entry.ok).map((entry) => ({ code: entry.code, msg: entry.msg })),
        unknown,
      };
    }

    async function previewOrApplyPlan(plan, week, options, status) {
      const preflight = Boolean(options && options.preflight);
      const vm = findTimesheetVm();
      const page = pageWeekInfo();
      if (!week.weekEnd) week.weekEnd = page.weekEnd;
      if (!preflight && week.weekEnd !== page.weekEnd) {
        throw new Error(`当前页面是 ${weekLabel(page.weekEnd)}，这组数据属于 ${weekLabel(week.weekEnd)}。请先在 TIM 打开对应周，再点应用。`);
      }
      const table = preflight && Array.isArray(options.table) ? options.table : vm.$data.tableData;
      if (!Array.isArray(table)) throw new Error("当前页面没有可编辑的表格。");
      const changes = [];
      const ambiguous = [];
      const shortfalls = [];
      const misses = [];
      const newEntries = [];
      const descChanges = [];
      const descConflicts = [];
      if (week.mode === "delta" || week.mode === "target") {
        const descTouched = new Map();
        week.items.forEach((item) => {
          const netByDay = item.netByDay || item.dayDeltas || {};
          const base = {
            timeType: item.timeType,
            type: item.type,
            engCode: item.engCode,
            activity: item.activity,
            description: item.description,
          };
          const desired = Object.assign({}, base, item.override || {});
          const structuralChanged = ["timeType", "type", "engCode", "activity"].some((field) => String(desired[field] == null ? "" : desired[field]).trim() !== String(base[field] == null ? "" : base[field]).trim());
          const dayNets = dayFields.map((day) => [day, round1(netByDay[day] || 0)]).filter(([, net]) => Math.abs(net) >= 0.05);
          if (!dayNets.length) return;
          const positives = dayFields.filter((day) => (netByDay[day] || 0) > 0.049);
          if (structuralChanged) {
            const foundOld = findRowForPlan(table, base);
            if (foundOld.row && foundOld.ambiguous) ambiguous.push(item);
            const foundNew = findRowForPlan(table, desired);
            if (foundNew.row && foundNew.row !== foundOld.row && foundNew.ambiguous) ambiguous.push(item);
            dayNets.forEach(([day, net]) => {
              if (foundOld.row) {
                const from = parseNumber(foundOld.row[day]);
                const raw = round1(from - Math.abs(net));
                let to = raw;
                if (raw < 0) {
                  shortfalls.push({
                    item,
                    day,
                    from,
                    delta: -Math.abs(net)
                  });
                  to = 0;
                }
                if (Math.abs(to - from) >= 0.05) {
                  changes.push({
                    row: foundOld.row,
                    day,
                    from,
                    to,
                    engCode: base.engCode,
                    activity: base.activity,
                    move: "out"
                  });
                }
              }
              if (net > 0.049 && foundNew.row && foundNew.row !== foundOld.row) {
                const from = parseNumber(foundNew.row[day]);
                const to = round1(net);
                if (Math.abs(to - from) >= 0.05) {
                  changes.push({
                    row: foundNew.row,
                    day,
                    from,
                    to,
                    engCode: desired.engCode,
                    activity: desired.activity,
                    move: "in"
                  });
                }
              }
            });
            if (!foundNew.row && positives.length) {
              newEntries.push({
                timeType: desired.timeType,
                type: desired.type,
                engCode: desired.engCode,
                activity: desired.activity,
                description: desired.description,
                loc1: item.loc1,
                loc2: item.loc2,
                hoursByDay: Object.fromEntries(dayFields.map((day) => [day, Math.max(0, netByDay[day] || 0)])),
              });
            }
            if (!foundOld.row && !foundNew.row && !positives.length) misses.push(item);
            return;
          }
          const pair = pairDescRow(table, Object.assign({}, item, {
            description: desired.description
          }));
          const row = pair.row;
          if (row && pair.ambiguous) ambiguous.push(item);
          if (row) {
            const targetDesc = String(desired.description == null ? "" : desired.description).trim();
            const currentDesc = String(row.description == null ? "" : row.description);
            if (normDesc(currentDesc) !== normDesc(targetDesc)) {
              const claimed = descTouched.get(row);
              if (claimed === undefined) {
                if (!pair.ambiguous) {
                  descTouched.set(row, targetDesc);
                  descChanges.push({
                    row,
                    from: currentDesc,
                    to: String(desired.description == null ? "" : desired.description),
                    engCode: desired.engCode,
                    activity: desired.activity
                  });
                }
              } else if (normDesc(claimed) !== normDesc(targetDesc)) {
                descConflicts.push(item);
              }
            }
          }
          if (!row) {
            if (positives.length) {
              newEntries.push({
                timeType: desired.timeType,
                type: desired.type,
                engCode: desired.engCode,
                activity: desired.activity,
                description: desired.description,
                loc1: item.loc1,
                loc2: item.loc2,
                hoursByDay: Object.fromEntries(dayFields.map((day) => [day, Math.max(0, netByDay[day] || 0)])),
              });
            } else {
              misses.push(item);
            }
            return;
          }
          dayNets.forEach(([day, net]) => {
            const from = parseNumber(row[day]);
            if (Math.abs(from - net) < 0.05) return;
            let to;
            if (net > 0) {
              to = round1(net);
            } else {
              const raw = round1(from + net);
              to = raw;
              if (raw < 0) {
                shortfalls.push({
                  item,
                  day,
                  from,
                  delta: net
                });
                to = 0;
              }
            }
            if (Math.abs(to - from) < 0.05) return;
            changes.push({
              row,
              day,
              from,
              to,
              engCode: desired.engCode,
              activity: desired.activity
            });
          });
        });
      } else {
        week.entries.forEach((entry) => {
          const found = findRowForPlan(table, entry);
          if (!found.row) {
            if (dayFields.some((day) => parseNumber(entry.hoursByDay[day]) > 0)) newEntries.push(entry);
            return;
          }
          if (found.ambiguous) ambiguous.push(entry);
          dayFields.forEach((day) => {
            const from = parseNumber(found.row[day]);
            const to = parseNumber(entry.hoursByDay[day]);
            if (from === to) return;
            changes.push({
              row: found.row,
              day,
              from,
              to,
              engCode: entry.engCode,
              activity: entry.activity
            });
          });
        });
      }
      if (!changes.length && !newEntries.length && !descChanges.length) {
        return {
          noop: true,
          preflight,
          week,
          changes,
          newEntries,
          descChanges,
          descConflicts,
          ambiguous,
          shortfalls,
          misses,
        };
      }
      const beforeTotal = round1(table.reduce((sum, row) => sum + (isBlankRow(row) ? 0 : dayFields.reduce((acc, day) => acc + parseNumber(row[day]), 0)), 0));
      const expectedTotal = round1(beforeTotal + changes.reduce((sum, change) => sum + (change.to - change.from), 0) + newEntries.reduce((sum, entry) => sum + totalHours(entry), 0));
      const rowDelta = new Map();
      changes.forEach((change) => {
        rowDelta.set(change.row, round1((rowDelta.get(change.row) || 0) + (change.to - change.from)));
      });
      let clearRows = 0;
      rowDelta.forEach((delta, row) => {
        const current = dayFields.reduce((sum, day) => sum + parseNumber(row[day]), 0);
        if (current > 0.049 && round1(current + delta) < 0.05) clearRows += 1;
      });
      if (preflight) {
        return {
          preflight: true,
          week,
          changes,
          newEntries,
          descChanges,
          descConflicts,
          ambiguous,
          shortfalls,
          misses,
          clearRows,
        };
      }
      const signature = JSON.stringify({
        week: week.weekEnd,
        mode: week.mode,
        changes: changes.map((change) => [change.engCode, change.activity, change.day, change.from, change.to]),
        desc: descChanges.map((change) => [change.engCode, change.activity, change.from, change.to]),
        added: newEntries.length,
      });      if (!options.confirm || options.confirm !== signature) {
        return {
          needConfirm: true,
          signature,
          week,
          changes,
          newEntries,
          descChanges,
          descConflicts,
          ambiguous,
          shortfalls,
          misses,
          clearRows,
        };
      }
      rememberWeekSnapshot(table);
      pushUndoSnapshot(table);
      state.addedCount = newEntries.length;
      descChanges.forEach((change) => {
        if (vm.$set) vm.$set(change.row, "description", change.to);
        else change.row.description = change.to;
      });
      changes.forEach((change) => {
        change.row[change.day] = change.to ? String(change.to.toFixed(1)) : "";
        change.row.total = null;
        change.row.rowTotal = dayFields.reduce((sum, day) => sum + parseNumber(change.row[day]), 0).toFixed(1);
      });
      const touchedRows = new Set(changes.map((change) => change.row));
      const clearedRows = [];
      for (let index = table.length - 1; index >= 0; index -= 1) {
        const row = table[index];
        if (!touchedRows.has(row)) continue;
        const total = dayFields.reduce((sum, day) => sum + parseNumber(row[day]), 0);
        if (total >= 0.05) continue;
        clearedRows.push({
          engCode: String(row.engCode || ""),
          activity: String(row.activity || "")
        });
        table.splice(index, 1);
      }
      if (clearedRows.length) {
        table.forEach((row, index) => {
          row.$index = index;
        });
        if (!table.some(isBlankRow)) {
          try {
            vm.addRow?.();
          } catch {}
        }
      }
      let builtRows = [];
      if (newEntries.length) {
        const validated = await validateAndBuild(weekTsv(newEntries), status);
        builtRows = validated.rows;
        builtRows.forEach((row) => table.push(row));
        table.forEach((row, index) => {
          row.$index = index;
        });
      }
      vm.$nextTick?.(() => {});
      refreshSummary();
      return {
        applied: true,
        changes: changes.length,
        descChanged: descChanges.length,
        descConflicts: descConflicts.length,
        added: builtRows.length,
        cleared: clearedRows.length,
        clearedRows,
        ambiguous: ambiguous.length,
        shortfalls: shortfalls.length,
        misses: misses.length,
        week,
        beforeTotal,
        expectedTotal,
        descChangeCells: descChanges.map((change) => ({
          row: change.row,
          to: change.to,
          engCode: change.engCode,
          activity: change.activity,
        })),
        changeCells: changes.map((change) => ({
          row: change.row,
          day: change.day,
          to: change.to,
          engCode: change.engCode,
          activity: change.activity,
        })),
      };
    }

    async function getEngList(type) {
      if (!state.cache.engLists.has(type)) {
        const data = await apiJson(`/@gw/admin-api/timesheet/info/eng/my-eng?engType=${encodeURIComponent(type)}`);
        state.cache.engLists.set(type, Array.isArray(data) ? data : []);
      }
      return state.cache.engLists.get(type);
    }
    async function getLookup(type, engCode) {
      const key = `${type}:${engCode}`;
      if (!state.cache.lookups.has(key)) {
        const data = await apiJson(`/@gw/admin-api/timesheet/info/eng/get-code-status?engCode=${encodeURIComponent(engCode)}&engType=${encodeURIComponent(type)}`);
        state.cache.lookups.set(key, data || {});
      }
      return state.cache.lookups.get(key);
    }
    async function getLocations(loc1) {
      const key = normalizeLoc1(loc1 || "CHN");
      if (!state.cache.locations.has(key)) {
        const data = await apiJson("/@gw/admin-api/system/dict_data/get?categoryCode=EyWorkLocation&functionType=default", {
          method: "POST",
          body: {
            countryCode: key
          },
        });
        state.cache.locations.set(key, Array.isArray(data) ? data : []);
      }
      return state.cache.locations.get(key);
    }

    const TYPE_LABELS = {
      P: "P — Authorized Project",
      C: "C — Chargeable",
      N: "N — Non-chargeable",
    };

    function currentTimeTypes() {
      try {
        const vm = findTimesheetVm();
        const list = Array.isArray(vm.$data.statusTimeType) ? vm.$data.statusTimeType : [];
        const types = list.map((item) => ({
          value: String(item.value || "").trim(),
          label: String(item.label || "").trim() || String(item.value || "").trim(),
        })).filter((item) => item.value);
        if (types.length) return types;
      } catch {}
      return [{
        value: "01",
        label: "Regular Time"
      }, {
        value: "03",
        label: "Over Time/Other Time"
      }];
    }

    function looseKey(value) {
      return String(value || "").toUpperCase().replace(/[^A-Z0-9\u4e00-\u9fa5]/g, "");
    }

    async function loadMyEngLists(force) {
      if (!force && state.myEng.loadedAt && Date.now() - state.myEng.loadedAt < 300000) return state.myEng;
      const result = {
        byCode: new Map(),
        loadedAt: 0,
        error: "",
      };
      await Promise.all(["P", "C", "N"].map(async (type) => {
        try {
          const list = await getEngList(type);
          (Array.isArray(list) ? list : []).forEach((item) => {
            const code = String(item.engCode || "").trim();
            if (!code) return;
            const key = looseKey(code);
            if (!result.byCode.has(key)) result.byCode.set(key, []);
            const hits = result.byCode.get(key);
            if (hits.some((hit) => hit.type === type)) return;
            hits.push({
              type,
              code,
              name: String(item.engName || item.engAlias || "").trim(),
            });
          });
        } catch (err) {
          if (!result.error) result.error = String(err && err.message || err);
        }
      }));
      result.loadedAt = result.error ? 0 : Date.now();
      state.myEng = result;
      return result;
    }

    function allEngHits(myEng) {
      const hits = [];
      myEng.byCode.forEach((list) => list.forEach((hit) => hits.push(hit)));
      return hits;
    }

    function engOptionList(myEng, query) {
      const q = looseKey(query);
      const hits = allEngHits(myEng);
      const scored = [];
      hits.forEach((hit) => {
        const code = looseKey(hit.code);
        const name = looseKey(hit.name);
        let score = 0;
        if (!q) score = 1;
        else if (code === q) score = 100;
        else if (name && name === q) score = 90;
        else if (name && name.includes(q)) score = 70;
        else if (q.length >= 2 && (code.startsWith(q) || code.endsWith(q))) score = 60;
        else if (q.length >= 3 && code.includes(q)) score = 50;
        if (score > 0) scored.push({
          hit,
          score
        });
      });
      scored.sort((a, b) => b.score - a.score || String(a.hit.code).localeCompare(String(b.hit.code)));
      return scored.slice(0, 40).map(({
        hit
      }) => ({
        value: hit.code,
        label: `${hit.code} — ${hit.name || "(无名称)"} [${hit.type}]`,
      }));
    }

    function typeOptionList(hits) {
      return hits.map((hit) => ({
        value: hit.type,
        label: TYPE_LABELS[hit.type] || hit.type,
      }));
    }

    function descriptionMatcher() {
      const rule = pageDescriptionRule();
      if (!rule) return null;
      if (typeof rule.test === "function") return rule;
      try {
        const text = String(rule);
        const match = text.match(/^\/(.*)\/([a-z]*)$/);
        return match ? new RegExp(match[1], match[2]) : new RegExp(text);
      } catch {
        return null;
      }
    }

    function sheetTextFromRows(rows) {
      return rows.map((row) => row.join("\t")).join("\n");
    }

    async function mapLimit(list, limit, fn) {
      const out = new Array(list.length);
      let cursor = 0;
      const workers = Array.from({
        length: Math.min(limit, Math.max(list.length, 1)),
      }, async () => {
        while (cursor < list.length) {
          const index = cursor++;
          out[index] = await fn(list[index], index);
        }
      });
      await Promise.all(workers);
      return out;
    }

    async function inspectSheet(text) {
      const rows = splitSheetRows(text);
      const result = {
        rows,
        issues: [],
        fixes: [],
        skipped: "",
        retryable: false,
        inspected: 0,
      };
      if (rows.length < 2) {
        result.skipped = "数据太短，跳过字段体检";
        return result;
      }
      const headers = rows[0].map(normalizeHeader);
      const col = {
        timeType: headerIndex(headers, [/^timetype$/, /^time$/]),
        type: headerIndex(headers, [/^type$/, /^engtype$/, /^engagementtype$/]),
        engCode: headerIndex(headers, [/^engcode$/, /^engagementcode$/, /^engagement$/]),
        activity: headerIndex(headers, [/^engagementactivitycode$/, /^activity$/, /^activitycode$/]),
        description: headerIndex(headers, [/^chargedescription$/, /^description$/, /^desc$/]),
        loc1: headerIndex(headers, [/^loc1$/, /^country$/, /^countrycode$/]),
        loc2: headerIndex(headers, [/^loc2$/, /^city$/, /^worklocation$/, /^worklocationcode$/, /^office$/]),
      };
      const trustedHeader = col.engCode >= 0 && (col.type >= 0 || col.activity >= 0 || col.timeType >= 0);
      if (!trustedHeader) {
        result.skipped = "这组数据没有可识别的表头，跳过字段体检";
        return result;
      }
      const myEng = await loadMyEngLists(false);
      if (!myEng.byCode.size) {
        result.skipped = "你的 TIM 清单暂时读取失败，已跳过字段核对（不影响填写，可稍后重试）";
        result.retryable = true;
        return result;
      }
      if (myEng.error) {
        result.issues.push({
          kind: "warn",
          rowNo: "",
          field: "项目清单",
          value: "",
          note: `部分类型清单读取失败：${myEng.error}（其余照常核对）`,
          options: [],
        });
      }
      const timeTypes = currentTimeTypes();
      const descRule = descriptionMatcher();
      const defaults = modelDefaults();
      const fixes = [];
      const rowInfo = [];
      const pairKeys = new Set();
      rows.slice(1).forEach((row, index) => {
        if (!row.some((cell) => String(cell || "").trim())) return;
        const rowNo = index + 2;
        const rowIndex = index + 1;
        const engRaw = String(row[col.engCode] || "").trim();
        const engCode = projectCodeFrom(engRaw) || engRaw;
        const typeRaw = col.type >= 0 ? String(row[col.type] || "").trim() : "";
        let type = normalizeType(typeRaw);
        const addIssue = (issue) => result.issues.push(Object.assign({
          rowNo,
          rowIndex,
          value: "",
          note: "",
          options: [],
          kind: "value",
        }, issue));
        if (!engCode) {
          addIssue({
            rowIndex,
            colIndex: col.engCode,
            field: "Engagement Code",
            note: "缺少 EngCode",
            options: engOptionList(myEng, ""),
          });
          return;
        }
        const hits = myEng.byCode.get(looseKey(engCode)) || [];
        if (!hits.length) {
          addIssue({
            rowIndex,
            colIndex: col.engCode,
            field: "Engagement Code",
            value: engRaw,
            note: "你的 TIM 清单里没有这个编号",
            options: engOptionList(myEng, engCode),
          });
          return;
        }
        if (engRaw !== engCode) {
          fixes.push({
            rowIndex,
            colIndex: col.engCode,
            from: engRaw,
            to: engCode,
            field: "Engagement Code",
          });
        }
        if (!typeRaw) {
          if (hits.length === 1) {
            type = hits[0].type;
            fixes.push({
              rowIndex,
              colIndex: col.type,
              from: "",
              to: type,
              field: "Engagement Type",
            });
          } else {
            addIssue({
              colIndex: col.type,
              field: "Engagement Type",
              value: "",
              note: "同一个编号出现在多个类型下，需要指明",
              options: typeOptionList(hits),
            });
            return;
          }
        } else if (!["C", "P", "N"].includes(type)) {
          addIssue({
            colIndex: col.type,
            field: "Engagement Type",
            value: typeRaw,
            note: "类型只能是 P / C / N",
            options: ["P", "C", "N"].map((value) => ({
              value,
              label: TYPE_LABELS[value]
            })),
          });
          return;
        } else if (!hits.some((hit) => hit.type === type)) {
          if (hits.length === 1) {
            fixes.push({
              rowIndex,
              colIndex: col.type,
              from: typeRaw,
              to: hits[0].type,
              field: "Engagement Type",
            });
            type = hits[0].type;
          } else {
            addIssue({
              colIndex: col.type,
              field: "Engagement Type",
              value: typeRaw,
              note: `这个编号在 TIM 里属于 ${hits.map((hit) => hit.type).join("/")}，不是 ${type}`,
              options: typeOptionList(hits),
            });
            return;
          }
        } else if (typeRaw !== type) {
          fixes.push({
            rowIndex,
            colIndex: col.type,
            from: typeRaw,
            to: type,
            field: "Engagement Type",
          });
        }
        if (col.timeType >= 0) {
          const ttRaw = String(row[col.timeType] || "").trim();
          const timeType = normalizeTimeType(ttRaw);
          if (!timeTypes.some((item) => item.value === timeType)) {
            addIssue({
              colIndex: col.timeType,
              field: "Time Type",
              value: ttRaw,
              note: "当前 TIM 只接受下面这些 Time Type",
              options: timeTypes.map((item) => ({
                value: item.value,
                label: `${item.value} — ${item.label}`
              })),
            });
          } else if (ttRaw !== timeType) {
            fixes.push({
              rowIndex,
              colIndex: col.timeType,
              from: ttRaw,
              to: timeType,
              field: "Time Type",
            });
          }
        }
        const info = {
          rowNo,
          rowIndex,
          type,
          engCode,
        };
        if (col.activity >= 0) {
          info.activityRaw = String(row[col.activity] || "").trim();
          pairKeys.add(`${type}\u0000${engCode}`);
        }
        if (col.loc2 >= 0) info.loc2Raw = String(row[col.loc2] || "").trim();
        if (col.loc1 >= 0) info.loc1Raw = String(row[col.loc1] || "").trim();
        if (col.description >= 0) info.description = String(row[col.description] || "");
        rowInfo.push(info);
      });
      const lookups = new Map();
      await mapLimit([...pairKeys], 6, async (key) => {
        const [type, engCode] = key.split("\u0000");
        try {
          lookups.set(key, await getLookup(type, engCode));
        } catch (err) {
          lookups.set(key, {
            __error: String(err && err.message || err)
          });
        }
      });
      for (const info of rowInfo) {
        if (info.activityRaw !== undefined) {
          const key = `${info.type}\u0000${info.engCode}`;
          const lookup = lookups.get(key) || {};
          if (lookup.__error) {
            result.issues.push({
              kind: "warn",
              rowNo: info.rowNo,
              field: "Activity",
              value: info.activityRaw,
              note: `无法读取该项目的活动清单：${lookup.__error}`,
              options: [],
            });
          } else {
            const activities = Array.isArray(lookup.engActivities) ? lookup.engActivities : [];
            const wanted = normalizeActivity(info.activityRaw);
            let hit = activities.find((item) => looseKey(item.code) === looseKey(wanted));
            let fixTo = hit ? String(hit.code) : "";
            if (!hit && wanted) {
              hit = activities.find((item) => looseKey(item.name) === looseKey(wanted) || looseKey(item.description) === looseKey(wanted));
              if (hit) fixTo = String(hit.code);
            }
            if (!hit) {
              result.issues.push({
                kind: "value",
                rowNo: info.rowNo,
                rowIndex: info.rowIndex,
                colIndex: col.activity,
                field: "Activity",
                value: info.activityRaw,
                note: wanted ? `${info.engCode} 下没有这个活动` : "缺少 Activity",
                options: activities.map((item) => ({
                  value: String(item.code),
                  label: `${item.code} — ${item.name || item.description || ""}`,
                })),
              });
            } else if (fixTo && info.activityRaw !== fixTo) {
              fixes.push({
                rowIndex: info.rowIndex,
                colIndex: col.activity,
                from: info.activityRaw,
                to: fixTo,
                field: "Activity",
              });
            }
          }
        }
        if (info.loc2Raw !== undefined && info.loc2Raw) {
          const loc1 = normalizeLoc1(info.loc1Raw || defaults.loc1);
          let locations = [];
          let locError = "";
          try {
            locations = await getLocations(loc1);
          } catch (err) {
            locError = String(err && err.message || err);
          }
          if (locError) {
            result.issues.push({
              kind: "warn",
              rowNo: info.rowNo,
              field: "Loc2",
              value: info.loc2Raw,
              note: `无法读取办公地点清单：${locError}`,
              options: [],
            });
          } else {
            const q = looseKey(info.loc2Raw);
            const hit = locations.find((item) => [item.workLocationCode, item.workLocationValue, item.workLocationName].some((value) => String(value || "").trim() && looseKey(value) === q));
            if (!hit) {
              result.issues.push({
                kind: "value",
                rowNo: info.rowNo,
                rowIndex: info.rowIndex,
                colIndex: col.loc2,
                field: "Loc2",
                value: info.loc2Raw,
                note: `Loc1 ${loc1} 下没有这个地点`,
                options: locations.map((item) => ({
                  value: String(item.workLocationCode || item.workLocationValue || ""),
                  label: `${item.workLocationCode || item.workLocationValue || ""} — ${item.workLocationName || ""}`,
                })).filter((item) => item.value),
              });
            } else {
              const canonical = String(hit.workLocationCode || hit.workLocationValue || "").trim();
              if (canonical && canonical !== info.loc2Raw) {
                fixes.push({
                  rowIndex: info.rowIndex,
                  colIndex: col.loc2,
                  from: info.loc2Raw,
                  to: canonical,
                  field: "Loc2",
                });
              }
            }
          }
        }
        if (info.description && descRule && !descRule.test(info.description)) {
          result.issues.push({
            kind: "desc",
            rowNo: info.rowNo,
            field: "Description",
            value: info.description,
            note: "描述里有 TIM 不允许的字符（保存时会报错），请手动删改",
            options: [],
          });
        }
        result.inspected += 1;
      }
      result.fixes = fixes;
      return result;
    }

    function totalHours(entry) {
      return dayFields.reduce((sum, day) => sum + parseNumber(entry.hoursByDay[day]), 0);
    }
    async function validateAndBuild(text, status) {
      const entries = parseExcel(text);
      if (!entries.length) throw new Error("No Excel rows parsed.");
      const errors = [];
      const warnings = [];
      const built = [];
      const lookupCache = new Map();
      const descRule = descriptionMatcher();
      const needOtEvidence = featureFlag("ts:timesheet:otApprovalEvidence");
      const needOtNotes = featureFlag("ts:timeSheet:timesheetOtNotes");
      for (const [index, entry] of entries.entries()) {
        if (status) status(`Validating row ${index + 1}/${entries.length}...`);
        if (!["01", "02", "03"].includes(entry.timeType)) errors.push(`Row ${entry.sourceIndex}: invalid Time Type ${entry.timeType}`);
        if (!["C", "P", "N"].includes(entry.type)) errors.push(`Row ${entry.sourceIndex}: invalid Type ${entry.type}`);
        if (!entry.engCode) errors.push(`Row ${entry.sourceIndex}: missing EngCode`);
        if (!entry.activity) errors.push(`Row ${entry.sourceIndex}: missing Activity`);
        if (!entry.loc1) errors.push(`Row ${entry.sourceIndex}: missing Loc1`);
        if (!entry.loc2) errors.push(`Row ${entry.sourceIndex}: missing Loc2`);
        if (entry.legacyTimeType) warnings.push(`Row ${entry.sourceIndex}: Time Type 02 已停用，已自动按 03（Over Time/Other Time）填入。`);
        if (descRule && entry.description && !descRule.test(entry.description)) {
          warnings.push(`Row ${entry.sourceIndex}: 描述含 TIM 不允许的特殊字符，保存时可能报错。`);
        }
        if (!Object.values(entry.hoursByDay).some((value) => parseNumber(value))) warnings.push(`Row ${entry.sourceIndex}: no hours entered`);
        dayFields.forEach((day) => {
          const hours = parseNumber(entry.hoursByDay[day]);
          if (hours < 0 || hours > 100) errors.push(`Row ${entry.sourceIndex}: ${day} hours ${hours} is out of range 0-100`);
        });
        if (errors.length) continue;
        const engList = await getEngList(entry.type);
        if (!engList.some((item) => String(item.engCode) === String(entry.engCode))) {
          errors.push(`Row ${entry.sourceIndex}: EngCode ${entry.engCode} is not in my-eng list for Type ${entry.type}`);
          continue;
        }
        const lookupKey = `${entry.type}:${entry.engCode}`;
        let lookup = lookupCache.get(lookupKey);
        if (!lookup) {
          lookup = await getLookup(entry.type, entry.engCode);
          lookupCache.set(lookupKey, lookup);
        }
        const activities = Array.isArray(lookup.engActivities) ? lookup.engActivities : [];
        const activity = activities.find((item) => String(item.code) === String(entry.activity));
        if (!activity) {
          errors.push(`Row ${entry.sourceIndex}: Activity ${entry.activity} is not valid for ${entry.type}/${entry.engCode}`);
          continue;
        }
        const locations = await getLocations(entry.loc1);
        const location = locations.find((item) => String(item.workLocationCode) === String(entry.loc2) || String(item.workLocationValue) === String(entry.loc2) || String(item.workLocationName) === String(entry.loc2));
        if (!location) {
          errors.push(`Row ${entry.sourceIndex}: Loc2 ${entry.loc2} is not valid under Loc1 ${entry.loc1}`);
          continue;
        }
        if (entry.type === "P" && lookup.engType && lookup.engType !== "P") {
          warnings.push(`Row ${entry.sourceIndex}: requested P/${entry.engCode}, lookup returned engType ${lookup.engType}; using requested Type P.`);
        }
        if (entry.timeType !== "01") {
          warnings.push(`Row ${entry.sourceIndex}: Time Type ${entry.timeType} 属于加班/其他工时，请确认审批人和说明；工具不填写审批字段。`);
          if (needOtEvidence || needOtNotes) warnings.push(`Row ${entry.sourceIndex}: 当前站点要求加班审批证据/说明（${[needOtEvidence ? "otApprovalEvidence" : "", needOtNotes ? "timesheetOtNotes" : ""].filter(Boolean).join("、")}），保存前请人工补齐。`);
        }
        const rowTotal = totalHours(entry).toFixed(1);
        built.push({
          timeType: entry.timeType,
          type: entry.type,
          engCode: String(entry.engCode),
          engName: lookup.engName || "",
          activity: String(entry.activity),
          description: entry.description || "",
          activityDescription: activity.description || activity.name || "",
          engDescription: lookup.engDescription || "",
          clientName: lookup.clientName ?? null,
          loc1: entry.loc1,
          loc2: location.workLocationCode || entry.loc2,
          saturday: entry.hoursByDay.saturday ? String(Number(entry.hoursByDay.saturday).toFixed(1)) : "",
          sunday: entry.hoursByDay.sunday ? String(Number(entry.hoursByDay.sunday).toFixed(1)) : "",
          monday: entry.hoursByDay.monday ? String(Number(entry.hoursByDay.monday).toFixed(1)) : "",
          tuesday: entry.hoursByDay.tuesday ? String(Number(entry.hoursByDay.tuesday).toFixed(1)) : "",
          wednesday: entry.hoursByDay.wednesday ? String(Number(entry.hoursByDay.wednesday).toFixed(1)) : "",
          thursday: entry.hoursByDay.thursday ? String(Number(entry.hoursByDay.thursday).toFixed(1)) : "",
          friday: entry.hoursByDay.friday ? String(Number(entry.hoursByDay.friday).toFixed(1)) : "",
          cityData: locations,
          total: null,
          rowTotal,
          "$cellEdit": true,
          "$timeType": entry.timeType,
          engSubType: lookup.engSubType ?? null,
          taskType: null,
          overtimeApproverEm: null,
          overtimeApproverEp: null,
          bdId: null,
          involvedCode: null,
          involvedName: null,
          fileList: [],
          apOppoCode: "",
          apOppoType: "",
          apOppoName: "",
          apOppoClientName: "",
          remark: null,
        });
      }
      if (errors.length) {
        const err = new Error(errors.slice(0, 8).join("\n"));
        err.errors = errors;
        err.warnings = warnings;
        throw err;
      }
      return {
        entries,
        rows: built,
        warnings
      };
    }

    function isBlankRow(row) {
      if (!row) return true;
      if (String(row.engCode || "").trim() || String(row.activity || "").trim() || String(row.description || "").trim()) return false;
      return dayFields.every((day) => !parseNumber(row[day]));
    }

    function refreshSummary() {
      const vm = findTimesheetVm();
      const rows = Array.isArray(vm.$data.tableData) ? vm.$data.tableData : [];
      const top = vm.$data.topData;
      if (!Array.isArray(top)) return;
      const types = ["C", "P", "N"];
      const sums = {
        C: {},
        P: {},
        N: {}
      };
      types.forEach((type) => dayFields.forEach((day) => {
        sums[type][day] = 0;
      }));
      rows.forEach((row) => {
        if (!types.includes(row.type)) return;
        dayFields.forEach((day) => {
          const value = parseNumber(row[day]);
          if (value) sums[row.type][day] += value;
        });
      });
      top.forEach((entry) => {
        let days = null;
        if (types.includes(entry.timesheetHeader)) days = sums[entry.timesheetHeader];
        else if (entry.timesheetHeader === "Total Time") {
          days = {};
          dayFields.forEach((day) => {
            days[day] = types.reduce((sum, type) => sum + sums[type][day], 0);
          });
        }
        if (!days) return;
        let total = 0;
        dayFields.forEach((day) => {
          const value = Number(days[day] || 0);
          total += value;
          if (entry[day] !== undefined) entry[day] = value.toFixed(1);
        });
        if (entry.total !== undefined) entry.total = total.toFixed(1);
      });
    }

    function insertRollforwardRows(rows) {
      const vm = findTimesheetVm();
      if (!Array.isArray(vm.$data.tableData)) {
        if (vm.$set) vm.$set(vm.$data, "tableData", []);
        else vm.$data.tableData = [];
      }
      const table = vm.$data.tableData;
      rememberWeekSnapshot(table);
      pushUndoSnapshot(table);
      state.addedCount = rows.length;
      const blanks = table.filter(isBlankRow);
      let reused = 0;
      while (reused < rows.length && reused < blanks.length) {
        Object.assign(blanks[reused], rows[reused]);
        reused += 1;
      }
      const appended = rows.slice(reused);
      appended.forEach((row) => table.push(row));
      table.forEach((row, index) => {
        row.$index = index;
      });
      vm.$nextTick?.(() => {});
      return {
        before: state.backup.length,
        after: table.length,
        added: rows.length,
        reused,
        appended: appended.length
      };
    }
    async function rollforwardFromLastWeek(options = {}) {
      const vm = findTimesheetVm();
      const upId = vm.$data.upTimesheetId;
      if (!upId) throw new Error("找不到上一周的工时表（upTimesheetId 为空）");
      const data = await apiJson("/@gw/admin-api/timesheet/info/item/get-info", {
        method: "POST",
        body: {
          timesheetId: upId,
          gpn: null,
          weekEnd: null
        },
      });
      const items = Array.isArray(data && data.itemList) ? data.itemList : [];
      const source = items.filter((item) => item && (item.engCode || dayFields.some((day) => parseNumber(item[day]))));
      if (!source.length) throw new Error("上周工时表里没有可复制的行");
      const nonBlank = (vm.$data.tableData || []).filter((row) => !isBlankRow(row));
      if (nonBlank.length && !options.force) {
        return {
          needConfirm: true,
          existing: nonBlank.length,
          source: source.length,
          upId
        };
      }
      const rows = [];
      const locationCache = new Map();
      for (const item of source) {
        const loc1 = normalizeLoc1(item.loc1 || "CHN");
        let cityData = (vm.$data.tableData || []).find((row) => Array.isArray(row.cityData) && normalizeLoc1(row.loc1) === loc1)?.cityData;
        if (!cityData) {
          if (!locationCache.has(loc1)) locationCache.set(loc1, await getLocations(loc1));
          cityData = locationCache.get(loc1);
        }
        const dayValues = {};
        let total = 0;
        dayFields.forEach((day) => {
          const value = parseNumber(item[day]);
          total += value;
          dayValues[day] = value ? String(Number(item[day]).toFixed(1)) : "";
        });
        rows.push({
          timeType: item.timeType || "01",
          type: item.type || "P",
          engCode: String(item.engCode || ""),
          engName: item.engName || "",
          activity: String(item.activity || ""),
          description: item.description || "",
          activityDescription: item.activityDescription || "",
          engDescription: item.engDescription || "",
          clientName: item.clientName == null ? null : item.clientName,
          loc1: loc1,
          loc2: item.loc2 || "",
          saturday: dayValues.saturday,
          sunday: dayValues.sunday,
          monday: dayValues.monday,
          tuesday: dayValues.tuesday,
          wednesday: dayValues.wednesday,
          thursday: dayValues.thursday,
          friday: dayValues.friday,
          cityData: cityData,
          total: null,
          rowTotal: total.toFixed(1),
          "$cellEdit": true,
          "$timeType": item.timeType || "01",
          engSubType: item.engSubType == null ? null : item.engSubType,
          taskType: null,
          overtimeApproverEm: null,
          overtimeApproverEp: null,
          bdId: null,
          involvedCode: null,
          involvedName: null,
          fileList: [],
          apOppoCode: "",
          apOppoType: "",
          apOppoName: "",
          apOppoClientName: "",
          remark: null,
        });
      }
      const result = insertRollforwardRows(rows);
      refreshSummary();
      return {
        ...result,
        source: source.length,
        upId
      };
    }

    function appendRows(rows) {
      const vm = findTimesheetVm();
      if (!Array.isArray(vm.$data.tableData)) {
        if (vm.$set) vm.$set(vm.$data, "tableData", []);
        else vm.$data.tableData = [];
      }
      rememberWeekSnapshot(vm.$data.tableData);
      pushUndoSnapshot(vm.$data.tableData);
      state.addedCount = rows.length;
      rows.forEach((row) => vm.$data.tableData.push(row));
      vm.$data.tableData.forEach((row, index) => {
        row.$index = index;
      });
      vm.$nextTick?.(() => {});
      return {
        before: state.backup.length,
        after: vm.$data.tableData.length,
        added: rows.length
      };
    }

    function undo() {
      const vm = findTimesheetVm();
      const rows = state.undoStack.length ? state.undoStack.pop() : state.backup;
      if (!rows) throw new Error("No backup to restore.");
      if (vm.$set) vm.$set(vm.$data, "tableData", rows.slice());
      else vm.$data.tableData = rows.slice();
      const restored = rows.length;
      state.backup = state.undoStack.length ? state.undoStack[state.undoStack.length - 1] : null;
      state.addedCount = 0;
      refreshSummary();
      return {
        restored
      };
    }

    function makeTemplate() {
      const labels = currentWeekLabels();
      const header = ["Time Type", "Type", "EngCode", "Activity", "Description", "Loc1", "Loc2", ...labels.map((item) => item.label)].join("\t");
      const line = ["01", "C", "", "0000", "", "CHN", "CHANGSHA", ...labels.map(() => "")].join("\t");
      return `${header}\n${line}`;
    }

    function xlsxEsc(value) {
      return String(value == null ? "" : value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
    }

    function xlsxCol(index) {
      let n = index + 1;
      let text = "";
      while (n > 0) {
        const rest = (n - 1) % 26;
        text = String.fromCharCode(65 + rest) + text;
        n = Math.floor((n - 1 - rest) / 26);
      }
      return text;
    }

    const CRC_TABLE = (() => {
      const table = new Uint32Array(256);
      for (let n = 0; n < 256; n += 1) {
        let value = n;
        for (let k = 0; k < 8; k += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
        table[n] = value >>> 0;
      }
      return table;
    })();

    function crc32(bytes) {
      let crc = 0xffffffff;
      for (let index = 0; index < bytes.length; index += 1) crc = CRC_TABLE[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
      return (crc ^ 0xffffffff) >>> 0;
    }

    function zipStore(files) {
      const encoder = new TextEncoder();
      const parts = [];
      const central = [];
      let offset = 0;
      files.forEach((file) => {
        const nameBytes = encoder.encode(file.name);
        const dataBytes = typeof file.data === "string" ? encoder.encode(file.data) : file.data;
        const crc = crc32(dataBytes);
        const local = new Uint8Array(30 + nameBytes.length);
        const lv = new DataView(local.buffer);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint16(4, 20, true);
        lv.setUint16(6, 0x0800, true);
        lv.setUint32(14, crc, true);
        lv.setUint32(18, dataBytes.length, true);
        lv.setUint32(22, dataBytes.length, true);
        lv.setUint16(26, nameBytes.length, true);
        local.set(nameBytes, 30);
        parts.push(local, dataBytes);
        const dir = new Uint8Array(46 + nameBytes.length);
        const dv = new DataView(dir.buffer);
        dv.setUint32(0, 0x02014b50, true);
        dv.setUint16(4, 20, true);
        dv.setUint16(6, 20, true);
        dv.setUint16(8, 0x0800, true);
        dv.setUint32(16, crc, true);
        dv.setUint32(20, dataBytes.length, true);
        dv.setUint32(24, dataBytes.length, true);
        dv.setUint16(28, nameBytes.length, true);
        dv.setUint32(42, offset, true);
        dir.set(nameBytes, 46);
        central.push(dir);
        offset += local.length + dataBytes.length;
      });
      const centralSize = central.reduce((sum, part) => sum + part.length, 0);
      const end = new Uint8Array(22);
      const ev = new DataView(end.buffer);
      ev.setUint32(0, 0x06054b50, true);
      ev.setUint16(8, files.length, true);
      ev.setUint16(10, files.length, true);
      ev.setUint32(12, centralSize, true);
      ev.setUint32(16, offset, true);
      const total = new Uint8Array(offset + centralSize + end.length);
      let cursor = 0;
      parts.concat(central, [end]).forEach((part) => {
        total.set(part, cursor);
        cursor += part.length;
      });
      return total;
    }

    async function collectTemplateData(progress) {
      const note = (message) => {
        if (progress) progress(message);
      };
      note("正在读取你的 TIM 字段…");
      const timeTypes = currentTimeTypes();
      const myEng = await loadMyEngLists(true);
      const engByType = { P: [], C: [], N: [] };
      myEng.byCode.forEach((hits) => {
        hits.forEach((hit) => {
          if (!engByType[hit.type]) return;
          engByType[hit.type].push({ code: hit.code, name: hit.name || "" });
        });
      });
      Object.keys(engByType).forEach((type) => engByType[type].sort((a, b) => String(a.code).localeCompare(String(b.code))));
      const pairs = [];
      Object.keys(engByType).forEach((type) => {
        engByType[type].forEach((eng) => {
          if (/^[A-Za-z0-9]+$/.test(eng.code)) pairs.push({ type, code: eng.code });
        });
      });
      note(`正在读取 ${pairs.length} 个 engagement 的活动清单…`);
      const activities = new Map();
      await mapLimit(pairs, 6, async (pair) => {
        try {
          const lookup = await getLookup(pair.type, pair.code);
          const list = Array.isArray(lookup && lookup.engActivities) ? lookup.engActivities : [];
          const cleaned = list.map((act) => ({
            code: String(act.code || act.name || "").trim(),
            desc: String(act.description || act.name || "").trim(),
          })).filter((act) => act.code);
          if (cleaned.length) activities.set(`${pair.type}|${pair.code}`, cleaned);
        } catch {}
      });
      note("正在读取地点清单…");
      let locations = [];
      try {
        const list = await getLocations("CHN");
        locations = (Array.isArray(list) ? list : []).map((item) => String(item.workLocationCode || item.workLocationValue || item.code || "").trim()).filter(Boolean);
      } catch {}
      return { timeTypes, engByType, activities, locations };
    }

    function buildTemplateXlsx(data) {
      const lists = [];
      const usedNames = new Set();
      const addColumn = (header, values, name) => {
        let finalName = "";
        if (name && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !usedNames.has(name)) {
          finalName = name;
          usedNames.add(name);
        }
        lists.push({ header, values, name: finalName });
        return finalName;
      };
      addColumn("TimeType", data.timeTypes.map((item) => item.value), "TTList");
      addColumn("Type", ["P", "C", "N"], "TypeList");
      ["P", "C", "N"].forEach((type) => {
        const engs = data.engByType[type] || [];
        addColumn(`ENG_${type}`, engs.map((eng) => `${eng.code} — ${eng.name || ""}`.trim()), engs.length ? `ENG_${type}` : "");
      });
      addColumn("Loc1", ["CHN"], "LOC1List");
      addColumn("LOC_CHN", data.locations, data.locations.length ? "LOC_CHN" : "");
      const activityPairs = [];
      Object.keys(data.engByType).forEach((type) => {
        (data.engByType[type] || []).forEach((eng) => {
          const list = data.activities.get(`${type}|${eng.code}`) || [];
          if (!list.length) return;
          const name = `ACT_${type}_${eng.code}`;
          const codes = list.map((act) => act.code);
          if (addColumn(name, codes, name)) activityPairs.push({ type, code: eng.code });
        });
      });
      const columnRange = (index, count) => {
        const letter = xlsxCol(index);
        return `Lists!$${letter}$2:$${letter}$${count + 1}`;
      };
      const definedNames = lists
        .map((column, index) => column.name ? `<definedName name="${xlsxEsc(column.name)}">${xlsxEsc(columnRange(index, column.values.length))}</definedName>` : "")
        .filter(Boolean)
        .join("");
      const labels = currentWeekLabels().map((item) => item.label);
      const header = ["Time Type", "Type", "EngCode", "Activity", "Description", "Loc1", "Loc2"].concat(labels, ["Total"]).concat(["Code"]);
      const inline = (ref, value) => value === "" || value == null ? "" : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xlsxEsc(value)}</t></is></c>`;
      const rows = [];
      rows.push(`<row r="1">${header.map((text, index) => inline(`${xlsxCol(index)}1`, text)).join("")}</row>`);
      const maxRows = 200;
      for (let r = 2; r <= maxRows; r += 1) {
        const cells = [];
        if (r === 2) {
          cells.push(inline("A2", "01"), inline("B2", "P"), inline("F2", "CHN"));
        }
        cells.push(`<c r="O${r}"><f>IF(COUNT(H${r}:N${r})=0,"",SUM(H${r}:N${r}))</f></c>`);
        cells.push(`<c r="P${r}"><f>IFERROR(LEFT($C${r},FIND(" —",$C${r})-1),$C${r})</f></c>`);
        rows.push(`<row r="${r}">${cells.join("")}</row>`);
      }
      const validations = [];
      const addValidation = (sqref, formula) => validations.push(`<dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1" errorStyle="warning" errorTitle="下拉里没有？" error="下拉选项是下载当天的清单。可以直接手动输入，粘贴回面板时会按 TIM 实时清单核对并纠正。" sqref="${sqref}"><formula1>${xlsxEsc(formula)}</formula1></dataValidation>`);
      addValidation(`A2:A${maxRows}`, "TTList");
      addValidation(`B2:B${maxRows}`, "TypeList");
      if (data.engByType.P.length || data.engByType.C.length || data.engByType.N.length) addValidation(`C2:C${maxRows}`, 'INDIRECT("ENG_"&$B2)');
      if (activityPairs.length) addValidation(`D2:D${maxRows}`, 'INDIRECT("ACT_"&$B2&"_"&$P2)');
      addValidation(`F2:F${maxRows}`, "LOC1List");
      if (data.locations.length) addValidation(`G2:G${maxRows}`, 'INDIRECT("LOC_"&$F2)');
      const sheet1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="5" max="5" width="46" customWidth="1"/><col min="16" max="16" hidden="1" width="10" customWidth="1"/></cols><sheetData>${rows.join("")}</sheetData><dataValidations count="${validations.length}">${validations.join("")}</dataValidations></worksheet>`;
      const listRows = [];
      const maxListLen = Math.max(1, ...lists.map((column) => column.values.length));
      for (let r = 0; r <= maxListLen; r += 1) {
        const cells = lists.map((column, index) => inline(`${xlsxCol(index)}${r + 1}`, r === 0 ? column.header : (column.values[r - 1] || "")));
        listRows.push(`<row r="${r + 1}">${cells.join("")}</row>`);
      }
      const sheet2 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${listRows.join("")}</sheetData></worksheet>`;
      const explainLines = [
        "使用说明",
        "下拉选项来自「下载模板当天」你的 TIM 清单。新增项目/活动后，旧模板下拉里可能没有，可以直接手动输入（会提示），粘贴回面板时会按 TIM 实时清单核对并纠正。",
        "批量添加项目：面板右上角 ⋯ →「批量加项目」，粘贴编号，一次加入 TIM 项目清单。",
        "Timesheet 表每行一项；填完复制整片区域，粘贴回面板，核对字段后再应用。",
        "宽表流水 表一行一笔流水（日期 + 小时，正负都行）。换项目/活动时：转出行填负数、转入行填正数，同一键的正负相加就是这一项当周最终保留的工时；Transfer Out / Transfer In 的写法也认。",
        "改历史周：粘贴宽表流水 → 设置描述规则 → ⋯ →「批量修改工时」→「一键开始处理」，逐周自动填入；每周请自己在 TIM 点保存，工具检测到保存后自动去下一周。",
        "工具只改 TIM 页面，不保存也不提交；保存请自己在 TIM 里点。扣到 0 小时的行 TIM 不接受，工具会自动清除。",
        "让同事更新：面板右上角 ⋯ →「检查更新」，会在后台自动更新到最新版；使用教程也在同一个菜单里。",
      ];
      const explainRows = explainLines.map((text, index) => `<row r="${index + 1}">${inline(`A${index + 1}`, text)}</row>`).join("");
      const sheet3 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="1" width="110" customWidth="1"/></cols><sheetData>${explainRows}</sheetData></worksheet>`;
      const wideHeader = ["Time Type", "Type", "EngCode", "Activity", "Description", "TransactionDate", "ChargeHours", "TransactionCycleDate"];
      const wideRows = [`<row r="1">${wideHeader.map((text, index) => inline(`${xlsxCol(index)}1`, text)).join("")}</row>`];
      const wideMax = 301;
      for (let r = 2; r <= wideMax; r += 1) wideRows.push(`<row r="${r}"></row>`);
      const wideValidations = [];
      const addWideValidation = (sqref, formula) => wideValidations.push(`<dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1" errorStyle="warning" errorTitle="下拉里没有？" error="下拉选项是下载当天的清单。可以直接手动输入，粘贴回面板时会按 TIM 实时清单核对并纠正。" sqref="${sqref}"><formula1>${xlsxEsc(formula)}</formula1></dataValidation>`);
      addWideValidation(`A2:A${wideMax}`, "TTList");
      addWideValidation(`B2:B${wideMax}`, "TypeList");
      if (data.engByType.P.length || data.engByType.C.length || data.engByType.N.length) addWideValidation(`C2:C${wideMax}`, 'INDIRECT("ENG_"&$B2)');
      const sheet4 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="5" max="5" width="46" customWidth="1"/><col min="6" max="8" width="16" customWidth="1"/></cols><sheetData>${wideRows.join("")}</sheetData><dataValidations count="${wideValidations.length}">${wideValidations.join("")}</dataValidations></worksheet>`;
      const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Timesheet" sheetId="1" r:id="rId1"/><sheet name="宽表流水" sheetId="4" r:id="rId5"/><sheet name="Lists" sheetId="2" state="hidden" r:id="rId2"/><sheet name="说明" sheetId="3" r:id="rId4"/></sheets><definedNames>${definedNames}</definedNames></workbook>`;
      const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs></styleSheet>`;
      return zipStore([
        {
          name: "[Content_Types].xml",
          data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet4.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
        },
        {
          name: "_rels/.rels",
          data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
        },
        {
          name: "xl/workbook.xml",
          data: workbook,
        },
        {
          name: "xl/_rels/workbook.xml.rels",
          data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/><Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet4.xml"/></Relationships>`,
        },
        {
          name: "xl/worksheets/sheet1.xml",
          data: sheet1,
        },
        {
          name: "xl/worksheets/sheet2.xml",
          data: sheet2,
        },
        {
          name: "xl/worksheets/sheet3.xml",
          data: sheet3,
        },
        {
          name: "xl/worksheets/sheet4.xml",
          data: sheet4,
        },
        {
          name: "xl/styles.xml",
          data: styles,
        },
      ]);
    }

    async function downloadExcelTemplate(progress) {
      const data = await collectTemplateData(progress);
      if (progress) progress("正在生成带下拉的 Excel 模板…");
      const bytes = buildTemplateXlsx(data);
      const blob = new Blob([bytes], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      });
      const link = document.createElement("a");
      const stamp = new Date().toISOString().slice(0, 10);
      link.href = URL.createObjectURL(blob);
      link.download = `timesheet-copilot-template-${stamp}.xlsx`;
      document.body.appendChild(link);
      link.click();
      setTimeout(() => {
        URL.revokeObjectURL(link.href);
        link.remove();
      }, 1000);
      return link.download;
    }
    async function copyText(text) {
      try {
        if (!navigator.clipboard?.writeText) return false;
        await Promise.race([navigator.clipboard.writeText(text), new Promise((_, reject) => setTimeout(() => reject(new Error("Clipboard timeout")), 650)), ]);
        return true;
      } catch {
        return false;
      }
    } // FY27 描述检查（POC）：只判断描述文本，不判断 SG 映射、工时数和人员权限。
    const FY27_SUFFIXES = ["-C", "-函证-C", "-Q", "-C-CSP01", "-C-CSP02", "-E1", "-函证-E1", "-E2", "-K1", "-L1", "-L2", "-K1-OSP盘点", "-J1-OSP盘点", "-K1-OSP权属", "-L1-OSP权属", "-F盘点实施全面", "-F盘点与账面核对", "-J1", "-N", "-M", "-PAL", "-VC&VD", "-U财务费用", "-U资产处置损益", "-U营业外收入", "-U营业外支出", "-PBC", "-合并附注（XXX）", "-Skywind", "-函证先行", "-UGP-TOD时点法", "-K2成本法", "-K2-OSP盘点", "-K2-OSP权属", "-P1其他应付款", "-P1应付股利", "-P1应付利息", "-P1其他流动负债", "-函证-应付账款", "-函证-合同负债", "-函证-预收账款", "-函证-其他应付账款", "-函证-应付股利", "-函证-应付利息", "-N&PSURL", "-G1其他应收款", "-G1应收股利", "-G1应收利息", "-G1其他流动资产", "-G3", "-函证-G3", "-函证-其他应收款", "-函证-应收股利", "-函证-应收利息", "-O", "-OOT", "-J1工程类", "-Q-OSP资本化", "-P4", "-U其他收益", "-D金融工具投资", "-C-WT", "-C-TOC", "-Q-WT", "-Q-TOC", "-N-WT", "-N-TOC", "-VCD-WT", "-VCD-TOC", "-K-WT", "-K-TOC", "-L1-WT", "-L1-TOC", "_AFS_基础套餐-方案定制", "_AFS_基础套餐-形成初稿", "_AFS_CFS-模板定制", "_AFS_CFS-生成底稿", "_AFS_数据整理-模板定制", "_AFS_数据整理-生成底稿", "_AFS_清Q管理", "_AFS_DB流程管理", "-其他-Q2", "-其他-C-OSP盘点", "-其他-C-CSPO3", "-其他-C-CSPO4", "-其他-C-CSPO5", "-其他-E4", "-其他-函证-E4", "-其他-G2", "-其他-F存货", "-其他-F盘点计划全面", "-其他-F盘点计划循环", "-其他-F盘点实施循环", "-其他-P3", "-其他-P5", "-其他-P6", "-其他-T", "-其他-UGP合同审阅", "-其他-UGP", "-其他-UGP-TOD时段法", "-其他-OSP成本倒轧", "-其他-V1-CSP03", "-其他-V1-CSP04", "-其他-V1-CSP05", "-其他-U制造费用", "-其他-U投资收益", "-其他-VC补充核查", "-其他-U研发费用", "-其他-OSP研发费用", "-其他-I1", "-其他-S", "-其他-K2公允价值法", "-其他-D交易性金融资产", "-其他-K2评估复核", "-其他-D评估复核", "-其他-T1", "-其他-TEPS", "-其他-T1评估复核", "-其他-H", "-其他-企业合并", "-其他-L3", "-其他-长期资产减值迹象识别", "-其他-长期资产减值测试", "-其他-长期资产减值评估复核", "-其他-LRE售后回租", "-其他-LRE转租赁", "-其他-IFRS18", "-其他-VSE-All", "-其他-VSE-AFS", "-其他-VSE-Canvas", "-其他-XXX（具体工作）", "-C-WT全流程", "-C-TOC全流程", "-N-WT全流程", "-N-TOC全流程", "-VCD-WT全流程", "-VCD-TOC全流程", "-K-WT全流程", "-K-TOC全流程", "-L1-WT全流程", "-L1-TOC全流程", "-VB-WT全流程", "-VB-TOC全流程", "-VPA-WT全流程", "-VPA-TOC全流程", "-Q-WT全流程", "-Q-TOC全流程", "-FSO-BCM_Review-简版", "-FSO-BCM_Review-详版", "-FSO-BCM-银行", "-FSO-BCM-非银", "-FSO-BCM-向央行借款&同业存款", "-FSO-BCM-应付债券", "-FSO-INS-内控", "-FSO-INS-C", "-FSO-INS-P", "-FSO-INS-S", "-FSO-INS-H(标类投资）", "-FSO-INS-H(投资函证）", "-FSO-INS-核数", "-FSO-批量底稿流程", "-FSO-WAM-函证全流程", "-FSO-WAM-产品", "-FSO-WAM-管理公司", "-FSO-PE-基金-C", "-FSO-PE-基金-C-函证", "-FSO-PE-基金-G", "-FSO-PE-基金-G-函证", "-FSO-PE-基金-P", "-FSO-PE-基金-T", "-FSO-PE-基金-U", "-FSO-PE-管理人-C", "-FSO-PE-管理人-C-函证", "-FSO-PE-管理人-G", "-FSO-PE-管理人-P", "-FSO-PE-管理人-U", "-FSO-PE-基金-Entity", "-FSO-PE-管理人-Entity", "-FSO-HK-BCM-Review", "-FSO-HK-BCM-check", "-FSO-HK-BCM-SWP", "-FSO-HK-INS-Section", "-FSO-HK-INS-专项报告", "-FSO-其他-XXX（具体工作）", "-LRE", "-ECL", "-PBOC信用报告", "-PBOC开立户清单", "-底稿迁移", "-SPA-AFS", "-SPA-TOD", "-SPA-WP", "-SPA-PBC", "-SPA-其他"];
    const FY27_WP_RE = /(?<!\d)(\d{8})(?!\d)\s*[-–—]\s*EDC\s*(\d{9})(?!\d)/gi;
    const FY27_SUFFIX_BOUNDARY = /^(?:[-_/（(\s]|[一-鿿])/;

    function fy27NormalizeText(value) {
      return String(value == null ? "" : value)
        .normalize("NFKC")
        .replace(/\u00a0/g, " ")
        .replace(/[–—−]/g, "-")
        .replace(/\s+/g, " ")
        .trim();
    }

    function fy27NormalizeSuffix(value) {
      return fy27NormalizeText(value).replace(/^[\s\-–—−_]+/, "").trim();
    }

    const FY27_SUFFIX_MAP = new Map(FY27_SUFFIXES.map((suffix) => [fy27NormalizeSuffix(suffix), suffix]));
    const FY27_SUFFIX_KEYS = Array.from(FY27_SUFFIX_MAP.keys()).sort((a, b) => b.length - a.length);

    function checkTimesheetDescriptions(rows) {
      const result = {
        total: 0,
        valid: 0,
        notes: 0,
        invalid: 0,
        unknown: 0,
        partial: false,
        missingDescription: false,
        issues: [],
      };
      const table = Array.isArray(rows) ? rows.filter((row) => row && !isBlankRow(row)) : [];
      result.total = table.length;
      if (!table.length) return result;

      const hasColumn = (key) => table.some((row) => Object.prototype.hasOwnProperty.call(row, key));
      result.missingDescription = !hasColumn("description");
      if (result.missingDescription) return result;
      result.partial = !hasColumn("engCode") || !hasColumn("activity");

      const add = (rowNo, status, reason, description) => {
        if (status === "VALID") {
          result.valid += 1;
          return;
        }
        if (status === "NOTES") result.notes += 1;
        else if (status === "INVALID") result.invalid += 1;
        else result.unknown += 1;
        result.issues.push({
          row: rowNo,
          status,
          reason,
          description
        });
      };

      table.forEach((row, index) => {
        const rowNo = Number.isFinite(Number(row.$index)) ? Number(row.$index) + 1 : index + 1;
        const eng = String(row.engCode == null ? "" : row.engCode).trim();
        const activity = String(row.activity == null ? "" : row.activity).trim();
        if (!eng) result.partial = true;
        const desc = fy27NormalizeText(row.description);
        const snippet = String(row.description == null ? "" : row.description)
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 90);

        if (!desc) {
          add(rowNo, "INVALID", "DESCRIPTION_EMPTY", snippet);
          return;
        }
        if (eng === "10000014") {
          add(rowNo, "NOTES", "IDLE_CATALOG", snippet);
          return;
        }
        if (eng === "47045612" && /^TRDA$/i.test(activity)) {
          add(rowNo, "NOTES", "TRDA_ADM_CATALOG", snippet);
          return;
        }
        if (eng === "47045612") {
          add(rowNo, "NOTES", "ADM_CATALOG", snippet);
          return;
        }
        if (/^TRDA$/i.test(activity)) {
          add(rowNo, "NOTES", "TRDA_CATALOG", snippet);
          return;
        }

        FY27_WP_RE.lastIndex = 0;
        const matches = Array.from(desc.matchAll(FY27_WP_RE));
        if (!matches.length) {
          if (/^(TPC|TRDA|OC|Admin)\s*[-–—]/i.test(desc)) {
            add(rowNo, "NOTES", "CATALOG_DESCRIPTION", snippet);
            return;
          }
          if (/^\d{8}$/.test(eng) && (!activity || /^WP01$/i.test(activity))) {
            add(rowNo, "INVALID", "WP_ORDER_MISSING", snippet);
            return;
          }
          add(rowNo, "UNKNOWN", "UNCLASSIFIED", snippet);
          return;
        }
        if (matches.length > 1) {
          add(rowNo, "INVALID", "MULTIPLE_WP", snippet);
          return;
        }

        const match = matches[0];
        const prefix = desc.slice(0, match.index).trim();
        if (eng && match[1] !== eng) {
          add(rowNo, "INVALID", "ENGAGEMENT_MISMATCH", snippet);
          return;
        }
        const tail = desc.slice(match.index + match[0].length).trim();
        if (!tail) {
          add(rowNo, "INVALID", "SUFFIX_MISSING", snippet);
          return;
        }
        const bare = fy27NormalizeSuffix(tail);
        let suffixOk = FY27_SUFFIX_MAP.has(bare);
        if (!suffixOk) {
          suffixOk = FY27_SUFFIX_KEYS.some((key) =>
            bare.startsWith(key) && bare.length > key.length && FY27_SUFFIX_BOUNDARY.test(bare.slice(key.length))
          );
        }
        if (!suffixOk) {
          add(rowNo, "INVALID", "SUFFIX_NOT_CANONICAL", snippet);
          return;
        }
        if (/SPA-/i.test(bare)) {
          add(rowNo, "NOTES", "SERVICE_DO_NOT_ORDER", snippet);
          return;
        }
        if (prefix) {
          add(rowNo, "NOTES", "EXTRA_PREFIX", snippet);
          return;
        }
        if (!eng) {
          add(rowNo, "NOTES", "PARTIAL_ENG", snippet);
          return;
        }
        add(rowNo, "VALID", "", snippet);
      });

      return result;
    }

    function createDescriptionCheck(root) {
      const tools = root.querySelector(".tools");
      if (!tools) return {
        run() {}
      };

      const style = document.createElement("style");
      style.textContent = `
      #bom-smart-fill-panel .poc-check {
        margin: 0 16px 10px;
        padding: 8px 10px;
        border: 1px solid rgba(0, 0, 0, .08);
        border-radius: 10px;
        background: #fbfbfb;
      }
      #bom-smart-fill-panel .poc-check.collapsed { padding: 6px 10px; }
      #bom-smart-fill-panel .poc-check.collapsed .poc-body { display: none; }
      #bom-smart-fill-panel .poc-head { display: flex; align-items: center; gap: 6px; min-height: 22px; line-height: 20px; cursor: pointer; }
      #bom-smart-fill-panel .poc-caret { margin-left: auto; color: rgba(0, 0, 0, .32); font-size: 10px; line-height: 1; transition: transform .15s ease; }
      #bom-smart-fill-panel .poc-check:not(.collapsed) .poc-caret { transform: rotate(90deg); }
      #bom-smart-fill-panel .poc-title { font-size: 12px; font-weight: 600; line-height: 20px; color: rgba(0, 0, 0, .78); }
      #bom-smart-fill-panel .poc-poc {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        box-sizing: border-box;
        height: 20px;
        padding: 0 6px;
        border: 1px solid #fed7aa;
        border-radius: 999px;
        background: #fff4e6;
        color: #b54708;
        font-size: 9px;
        font-weight: 700;
        line-height: 20px;
        letter-spacing: .03em;
      }
      #bom-smart-fill-panel .poc-state { color: rgba(0, 0, 0, .4); font-size: 10px; line-height: 20px; }
      #bom-smart-fill-panel .poc-run {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        box-sizing: border-box;
        margin-left: 4px;
        height: 20px;
        min-height: 20px;
        padding: 0 8px;
        border-radius: 7px;
        background: #fff;
        font-size: 10px;
        line-height: 20px;
      }
      #bom-smart-fill-panel .poc-summary { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; }
      #bom-smart-fill-panel .poc-chip {
        padding: 2px 7px;
        border-radius: 999px;
        background: #f2f4f7;
        color: rgba(0, 0, 0, .6);
        font-size: 10px;
      }
      #bom-smart-fill-panel .poc-chip.valid { background: #ecfdf3; color: #067647; }
      #bom-smart-fill-panel .poc-chip.notes { background: #fffaeb; color: #b54708; }
      #bom-smart-fill-panel .poc-chip.invalid { background: #fef3f2; color: #b42318; }
      #bom-smart-fill-panel .poc-chip.unknown { background: #fff4e6; color: #b54708; }
      #bom-smart-fill-panel .poc-chip.total { background: #f2f4f7; color: rgba(0, 0, 0, .6); }
      #bom-smart-fill-panel .poc-note {
        margin-top: 5px;
        color: rgba(0, 0, 0, .42);
        font-size: 10px;
        line-height: 1.4;
      }
      #bom-smart-fill-panel .poc-toggle {
        height: 22px;
        min-height: 22px;
        margin-top: 5px;
        padding: 0 8px;
        border-radius: 7px;
        background: #fff;
        font-size: 10px;
      }
      #bom-smart-fill-panel .poc-details {
        max-height: 140px;
        margin-top: 5px;
        padding-top: 5px;
        border-top: .5px solid rgba(0, 0, 0, .06);
        overflow: auto;
      }
      #bom-smart-fill-panel .poc-issue {
        padding: 4px 0;
        border-bottom: .5px solid rgba(0, 0, 0, .04);
        font-size: 10px;
        line-height: 1.4;
      }
      #bom-smart-fill-panel .poc-issue:last-child { border-bottom: 0; }
      #bom-smart-fill-panel .poc-issue-head { display: flex; align-items: center; gap: 6px; }
      #bom-smart-fill-panel .poc-issue-row { color: rgba(0, 0, 0, .7); font-weight: 600; }
      #bom-smart-fill-panel .poc-issue-status.invalid { color: #b42318; font-weight: 600; }
      #bom-smart-fill-panel .poc-issue-status.notes { color: #b54708; font-weight: 600; }
      #bom-smart-fill-panel .poc-issue-status.unknown { color: #b54708; font-weight: 600; }
      #bom-smart-fill-panel .poc-issue-desc { margin-top: 2px; color: rgba(0, 0, 0, .48); word-break: break-word; }
      #bom-smart-fill-panel .poc-more { padding: 5px 0 2px; color: rgba(0, 0, 0, .4); font-size: 10px; }
    `;
      root.appendChild(style);

      const box = document.createElement("div");
      box.className = "poc-check collapsed";
      box.innerHTML = `
      <div class="poc-head">
        <span class="poc-title">描述检查</span>
        <span class="poc-poc">POC</span>
        <span class="poc-state" hidden></span>
        <span class="poc-caret" aria-hidden="true">▸</span>
        <button class="poc-run" type="button" data-action="check">检查</button>
      </div>
      <div class="poc-body">
        <div class="poc-summary" hidden></div>
        <div class="poc-note">本功能暂处于 POC 阶段，当前仅校验描述文本，暂不检验 SG 单号等；结果仅供参考，不阻断填写流程。</div>
        <button class="poc-toggle" type="button" hidden>查看问题行</button>
        <div class="poc-details" hidden></div>
      </div>
    `;
      tools.after(box);

      box.querySelector(".poc-head").addEventListener("click", (event) => {
        if (event.target.closest("button")) return;
        box.classList.toggle("collapsed");
      });

      const state = box.querySelector(".poc-state");
      state.hidden = true;
      const summary = box.querySelector(".poc-summary");
      const note = box.querySelector(".poc-note");
      const toggle = box.querySelector(".poc-toggle");
      const details = box.querySelector(".poc-details");
      const baseNote = "本功能暂处于 POC 阶段，当前仅校验描述文本，暂不检验 SG 单号等；结果仅供参考，不阻断填写流程。";
      const reasonText = {
        DESCRIPTION_EMPTY: "描述为空",
        WP_ORDER_MISSING: "未识别到有效 WP 单号",
        MULTIPLE_WP: "包含多个 WP 单号",
        ENGAGEMENT_MISMATCH: "WP 单号与 EngCode 不一致",
        SUFFIX_MISSING: "缺少服务后缀",
        SUFFIX_NOT_CANONICAL: "后缀不在 FY27 标准后缀内",
        SERVICE_DO_NOT_ORDER: "SPA 系列请勿下单",
        EXTRA_PREFIX: "WP 单号前有额外文字",
        ADM_CATALOG: "ADM/OC 目录类描述，POC 未逐条比对",
        TRDA_ADM_CATALOG: "TRDA ADM 目录类描述，POC 未逐条比对",
        TRDA_CATALOG: "TRDA 目录类描述，POC 未逐条比对",
        IDLE_CATALOG: "Idle 目录类描述，POC 未逐条比对",
        CATALOG_DESCRIPTION: "目录类描述，POC 未逐条比对",
        UNCLASSIFIED: "非空描述，但暂无法分类，请自行核实填写是否合规",
        PARTIAL_ENG: "缺少 EngCode，未校验一致性",
      };
      const statusText = {
        INVALID: "不合规",
        NOTES: "需复核",
        UNKNOWN: "未分类"
      };
      let issueCount = 0;

      toggle.addEventListener("click", () => {
        const show = details.hidden;
        details.hidden = !show;
        toggle.textContent = show ? "收起问题行" : `查看问题行 (${issueCount})`;
      });

      function render(result) {
        summary.hidden = false;
        details.hidden = true;
        toggle.hidden = true;
        state.hidden = false;
        state.textContent = "已检查";

        if (result.missingDescription) {
          summary.innerHTML = `<span class="poc-chip total">未找到 Description 列</span>`;
          note.textContent = "当前表没有 Description 列。";
          return;
        }
        if (!result.total) {
          summary.innerHTML = `<span class="poc-chip total">暂无可检查行</span>`;
          note.textContent = baseNote;
          return;
        }

        const chips = [`<span class="poc-chip total">共 ${result.total} 行</span>`];
        if (result.valid) chips.push(`<span class="poc-chip valid">描述合规 ${result.valid}</span>`);
        if (result.notes) chips.push(`<span class="poc-chip notes">需复核 ${result.notes}</span>`);
        if (result.invalid) chips.push(`<span class="poc-chip invalid">不合规 ${result.invalid}</span>`);
        if (result.unknown) chips.push(`<span class="poc-chip unknown">未分类 ${result.unknown}</span>`);
        summary.innerHTML = chips.join("");
        note.textContent = baseNote + (result.partial ? " 部分列缺失，未完整校验。" : "");

        issueCount = result.issues.length;
        if (!issueCount) return;
        toggle.hidden = false;
        toggle.textContent = `查看问题行 (${issueCount})`;
        const items = result.issues.slice(0, 30).map((item) => {
          const statusClass = item.status === "INVALID" ? "invalid" : item.status === "NOTES" ? "notes" : "unknown";
          return `<div class="poc-issue">
          <div class="poc-issue-head">
            <span class="poc-issue-row">第 ${item.row} 行</span>
            <span class="poc-issue-status ${statusClass}">${statusText[item.status] || item.status}</span>
            <span>${escapeHtml(reasonText[item.reason] || item.reason)}</span>
          </div>
          <div class="poc-issue-desc">${escapeHtml(item.description || "（空）")}</div>
        </div>`;
        }).join("");
        details.innerHTML = items + (issueCount > 30 ? `<div class="poc-more">还有 ${issueCount - 30} 行未列出</div>` : "");
      }

      function run() {
        box.classList.remove("collapsed");
        try {
          state.textContent = "检查中";
          const vm = findTimesheetVm();
          const rows = Array.isArray(vm && vm.$data && vm.$data.tableData) ? vm.$data.tableData : [];
          render(checkTimesheetDescriptions(rows));
        } catch (err) {
          state.textContent = "检查不可用";
          summary.hidden = true;
          toggle.hidden = true;
          details.hidden = true;
          note.textContent = "POC 描述检查暂时不可用：" + (err && err.message ? err.message : String(err));
        }
      }

      return {
        run
      };
    }

    function createPanel() {
      const old = document.querySelector("#bom-smart-fill-panel");
      if (old) old.remove();
      const root = document.createElement("div");
      root.id = "bom-smart-fill-panel";
      const logoSrc = "data:image/gif;base64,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TqFK3drx5wKmWMM+Lcq1rEWgB4SKFavVrNuHA5SCXbu27du7B6lapct3LN6/A73O7cvXLmCzQJcyIMzY8OGocfcynuz4sU29gydTJmu55s+gVzWL9tuZZgEFaUOPFl25tMrImVePbu16atXYslfTrg3yM+7csnfz5nhaMvDjWTkP9whbNXLkwpdPxOz8+fPo0h36Vmu9O1bs2RUm/zXuvTz48AWbl18f9jz6n+TZs3e/fLv8++2Voy84/jf+9fR1Rt1/BH6nX3aCVVcgfgHihRZ3C/63GAIINGhWfwpG2B0DFKb1wAIKFECAdANquF6HByQAYgEFHOiabxmauBqHaR0AYgMtusjbgzHK2NeECHi4IgE61idXjz6KxWGQKQ5ZJIK3IZmkUx2qqACOAzwZXoJT8rWkkCESuV9DiUHY5YRpWcmilmMGJleXTtHYpANYstlmYFH6CCSYItp5J0HbLRbhl02G6eefBp2WWoQo3pgjohaphx+hHxoKKUYlrodmoX1eqlGg5clpI52PerpRcf6thmKlnZra1ZuCyv9GqJpEHuoqXAXEJ1qjV5Z660f2iUapk7+ShOFkKNKaZbFTHfkjk6PWyexJ8P22KrHTohSsALM6aWu2GmFIaa9igstSc3yWa65LBSyQQAIPhOjrujD9BIG69Oar77789uvvvwAHLPDABBds8MEIJ6zwwgw37PDDEEcs8cQUV7zVALVmqfHGHHfs8cca4ysQxiCXHPK3eWVssscij1RAADDHLPPMNNdsM80GGDTAzTzPbADKBBHQ89ABjHjSy0QnrbTRBBmg9M1MU+T00zgDTRHSVGdddXpTaw3zzxUJ7XXMUZeE9dhelw2A2Gir/VDXXoON0tloZy13YHBrfTdEbI//7bbLdaOdM3+B/63QAHnbvRLdgVOtX+JU791Q315bfVbjY0u+c92G5wX5052LxDjmSydat+TinW755aTrrRzidReg3eelszR660SrTbnWbO4e+eqs457167QnLftCsKMNfPDCPz140IE/6fvTx7d0e/M9q1080c97LvjyzGOftObRJzR97eyKn7Xa14+PUPJxgx+++kNrvv3QB7afe0z6Z7/y/yczyPncxzXByaR/PJOfQu6XvYIgMIEHVN5UTgcoBt6sejB5oM0UuEDODcSCNkOd9SQ4FRDWDGyb85tpSFiSAe7PhFubiQZrxsHDwdBnLhxa6FQyQ5rVMHWCM2BN/3o4sx92kH43M+L8nqbE9yHRZjtcHAtPcsPAiTCDUzQJ/J5YtJ4QUWYECKMYx0jGMpbxUDls3RWxyEWeRRFvbWziRb4ovDcOJI2N655N6Ig7O34QiWvkXxvdKJEUis+PUhwkFCfCR+7JESONJB0iR1bFpE2Sh4pc5ETwqDipRBJzlwTAFkn3yIx8snGhXJvwMHiUUxbOIpUMYSlNmcmapVKUrbtlSlzpQYtwsmeBHGItaabLUaYNMcOcmS5VSUFkJpNsmIolzGZ5KsGx6JrYzKY2s2mAZTLTa6zcSiOp2RBDru8t47xJ29CZxZeYk2re3GU7XfJO0LFzbORkSD3RV9SWdM5kn5a8Z+XUqUK3+NMn6zToPFsC0P0pFJ8EPeZDB/rPhDozbQDM6MfgYtF+Cs4AIA2pSEdK0pKaNJiB6ShXeIk9lI5MpeJ8piO1A1NPyrR+dmqoDgV6U1nStKAX7ekJc1rTqLC0eS7FJVA9KlSflrOorWyqU/UJVaMcVXhJ1WkDJypVmWW1ql7sagyputSVitVnRC1rTM8as6+q1aZs/VpaJRrUs7qVrmWRJhfnqrVwSgVjZgysYAdL2MKGMaeGFWw+LcbYxjr2sZCNrGQn66mAAAAh+QQJCAAAACwAAAAApgCqAIP////+23X+5I75+PX25bHy6tD/4Xnv7OTs3a3/9NcAAAAAAAAAAAAAAAAAAAAAAAAI/wABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkyhTqlzJsqXLlzBjypxJsybNAQkSDLDJU+aAAwgEBBCws6fRlQMICDAQoCnRo1BLDiiwtKnVoUWjauU4VenVr0+3ir14wOvXs2HHqn2YtOrZt2nXyj04VYDQt3ixzt07sOvdvHnj8h1b1i1gwIIHQ23L9LBjvYoXU/372HHiyD4LBK3M2WlWzD6VNu7M+TJolXVHk+5s+rTUyatje3adcupm2bhb0+7IGLdvyLtBpv5NXHdwinUpE/dt/DjbAqKXSwfuHHn06dObV6dLVTV26dq3C/9M/r38bPEKf143Xz588N7s47s/PTy+ferb/d7fj/94Yf4AzicXfACaZ4AABBBQwAGfuVZfgdMdiKCCDFanH4TLHZjgggM0eByBGK4mIYUdotfXeiFWNiKJJhZEXoqOGaAhiR62eCGMeM1YQAEltpgQiDgGsCKHPjIEZIp2bchjjUUa9GKKI3LIZJPcBeXdfkNWSGVER8anI4NTbpled1hOuKOWYk70ZHlZhplmQ35dWZyZS76ZUZeyRVmnnRo9iFubfPIG259mghmoR+oZxpmePR76EZ5vAeqoSH7m9WWjk4a05lmMupkpVyg21aann4Kq3KWklipoVZKqutJkSRKR6SpMOBk666245qrrrrz26uuvwAYr7LDEFmvsscgmq+yyzDbr7LPQRivttNRWa+212Gar7bbcduvtt+CGK+645JZr7rnopqvuuuy26+678MYr77z01mvvvfjmq+++/Pbr778AByzwwAQXbPDBCCes8MIMN+zwwxBHLPHEFFds8cUYZ6zxxhx37PHHIIcscpMBAQAh+QQJCAAAACwAAAAApgCqAIL/////7r/5+PH/8sz/8L327tf07+AAAAAI/wABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkyhTqlzJsqXLlzBjypxJsyZNATgF2Nw5U4CBAQEG6ORJdCXOAQQIBAg6tKjTkUeTLp0q9KlVj0eRTt3K9KpXjAIGaOXKterXsxCjKiVL1izatwizrmXL1i3cu3Ln0q3b9C5atXsDL7Xr1ypgwYgJF+YpF7HjwX0X18RZAKnex4IVS4Z5GDNmzZuNhpXquXTX0C0bm14NGrVIypZXyz7tumTn2awj18Y6+jLu3Ls/qv5NvHXwiQIqkybO3Phxh1GZS9/q/HnC29OlV7dOcHj279u5J/+P/b08ZO4KsZsHrxu9+vXlw2/2Dr++/MLv65dPev9tfv3MJUWAWELhdBx9ABInIIE5tYdaXgkGOKBYDaIn0H8RIrYghTlZOBCGGbK1YYEGethdWGOFqOGEJDroIWzLqUjWiBWaeF1vMnJFY4c2LgRiffyJVQCPPTKEIIA7llhkQzBmmKSLS95IHpAsDklklGnhuN6TWFZ05G9cdnnReL7hFuQAVioppkU+TTlbmGtm9ONecMap0ZeCnZkmlHZ6qZxndfbZUZsx0hWooLy5OSOLDfKJqJwolnnooyFFutWklL7Wm4AT7pmpSmoxeuWnKaHIoZqkulRjqqy26uqrsMaDKuustNZq66245qrrrrz26uuvwAYr7LDEFmvsscgmq+yyzDbr7LPQRivttNRWa+212Gar7bbcduvtt+CGK+645JZr7rnopqvuuuy26+678MYr77z01mvvvfjmq+++/Pbr778AByzwwAQXbPDBCCes8MIMN+zwwxBHLPHEFFds8cU9BgQAIfkECQgAAAAsAAAAAKYAqgCB////AAAAAAAAAAAACP8AAQgcSLCgwYMIEypcyLChw4cQI0qcSLGixYsYM2rcyLGjx48gQ4ocSbKkyZMoU6pcybKly5cwY8qcSbOmzZs4c+rcybOnz59AgwodSrSo0aNIkypdyrSp06dQo0qdSrWq1atYs2rdyrWr169gw4odS7as2bNo06pdy7at27dw48qdS7eu3bt48+rdy7ev37+AAwseTLiw4cOIEytezLix48eQI0ueTLmy5cuYM2vezLmz58+gQ4seTbq06dOoU6tezbq169ewY8ueTbu27du4c+vezbu379/AgwsfTry48ePIkytfzry58+fQo0ufTr269evYs2vfzr279+/gw4sPH0++vPnz6NOrX8++fcSAADs=";
      const logoHtml = logoSrc ? `<img src="${escapeHtml(logoSrc)}" alt="EY">` : "<span>EY</span>";
      root.innerHTML = `      <style>        #bom-smart-fill-panel {          position: fixed;          right: 18px;          bottom: 18px;          z-index: 2147483647;          width: min(520px, calc(100vw - 32px));          height: min(780px, calc(100vh - 32px));          min-width: 380px;          min-height: min(440px, calc(100vh - 32px));          max-width: calc(100vw - 16px);          max-height: calc(100vh - 16px);          background: #fff;          border: 1px solid rgba(0, 0, 0, .08);          border-radius: 18px;          box-shadow: 0 20px 54px rgba(16, 24, 40, .16);          color: rgba(0, 0, 0, .82);          font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif;          display: flex;          flex-direction: column;          overflow: hidden;        }        #bom-smart-fill-panel .resize-grip { position: absolute; right: 0; bottom: 0; width: 22px; height: 22px; display: flex; align-items: flex-end; justify-content: flex-end; padding: 2px; cursor: nwse-resize; touch-action: none; z-index: 4; color: rgba(0, 0, 0, .3); }        #bom-smart-fill-panel .resize-grip:hover { color: rgba(8, 127, 116, .8); }        #bom-smart-fill-panel .head,        #bom-smart-fill-panel .tools,        #bom-smart-fill-panel .paste-wrap,        #bom-smart-fill-panel .desc-bar,        #bom-smart-fill-panel .week-bar,        #bom-smart-fill-panel .eng-batch,        #bom-smart-fill-panel .field-check,        #bom-smart-fill-panel .notice-bar,        #bom-smart-fill-panel .poc-check { flex: 0 0 auto; }        #bom-smart-fill-panel .head {          display: flex;          align-items: flex-start;          gap: 12px;          padding: 14px 16px 10px;          cursor: move;          user-select: none;        }        #bom-smart-fill-panel .brand-logo {          width: 34px;          height: 34px;          border-radius: 10px;          background: #fff4e6;          display: flex;          align-items: center;          justify-content: center;          flex: 0 0 auto;          overflow: hidden;          border: .5px solid rgba(230, 126, 34, .16);        }        #bom-smart-fill-panel .brand-logo img {          width: 82%;          height: 82%;          object-fit: contain;          display: block;        }        #bom-smart-fill-panel .brand-logo span {          color: #2e2e38;          font-weight: 800;          font-size: 12px;        }        #bom-smart-fill-panel .title { flex: 1; min-width: 0; display: grid; gap: 2px; }        #bom-smart-fill-panel .title strong { font-size: 16px; font-weight: 600; line-height: 1.25; }        #bom-smart-fill-panel .title span { font-size: 12px; line-height: 1.45; color: rgba(0, 0, 0, .54); }        #bom-smart-fill-panel .close-btn {          width: 30px;          height: 30px;          border: 0;          border-radius: 10px;          background: rgba(0, 0, 0, .04);          color: rgba(0, 0, 0, .52);          font-size: 18px;          line-height: 1;        }        #bom-smart-fill-panel textarea {          display: none;        }        #bom-smart-fill-panel .tools {          position: relative;          display: flex;          gap: 10px;          padding: 0 16px 10px;        }        #bom-smart-fill-panel button {          min-height: 34px;          border: 1px solid rgba(0, 0, 0, .11);          background: #f7f7f7;          border-radius: 10px;          color: rgba(0, 0, 0, .82);          cursor: pointer;          font: inherit;          transition: transform .12s ease, background .12s ease, opacity .12s ease;        }        #bom-smart-fill-panel button:active { transform: scale(.98); }        #bom-smart-fill-panel button:disabled { cursor: default; opacity: .72; transform: none; }        #bom-smart-fill-panel .secondary-btn {          flex: 1;          height: 34px;          display: flex;          align-items: center;          justify-content: center;          gap: 7px;          font-size: 12px;          font-weight: 600;          line-height: 1;          white-space: nowrap;        }        #bom-smart-fill-panel .action-icon {          width: 18px;          height: 18px;          border-radius: 5px;          display: inline-flex;          align-items: center;          justify-content: center;          flex: 0 0 auto;        }        #bom-smart-fill-panel .excel-icon,        #bom-smart-fill-panel .data-icon { color: rgba(0, 0, 0, .78); }        #bom-smart-fill-panel .icon-btn {          width: 34px;          flex: 0 0 34px;          display: flex;          align-items: center;          justify-content: center;          color: rgba(0, 0, 0, .52);        }        #bom-smart-fill-panel .paste-wrap { padding: 0 16px 12px; }        #bom-smart-fill-panel .week-bar { display: flex; flex-wrap: nowrap; gap: 6px; padding: 0 16px 10px; overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: thin; }        #bom-smart-fill-panel .week-bar > * { flex: 0 0 auto; }        #bom-smart-fill-panel .week-bar::-webkit-scrollbar { height: 6px; }        #bom-smart-fill-panel .week-bar::-webkit-scrollbar-thumb { background: rgba(0, 0, 0, .14); border-radius: 999px; }        #bom-smart-fill-panel .week-bar[hidden] { display: none; }        #bom-smart-fill-panel .week-info { display: inline-flex; align-items: center; gap: 5px; min-height: 26px; padding: 3px 9px; border-radius: 8px; background: #f2f4f7; color: rgba(0, 0, 0, .55); font-size: 11px; white-space: nowrap; }        #bom-smart-fill-panel .week-info b { color: rgba(0, 0, 0, .78); font-weight: 600; }        #bom-smart-fill-panel .week-chip { display: inline-flex; flex-direction: column; align-items: flex-start; gap: 1px; min-height: 30px; padding: 4px 9px; border-radius: 8px; border: 1px solid rgba(0, 0, 0, .1); background: #fff; color: rgba(0, 0, 0, .7); font-size: 11px; line-height: 1.2; cursor: pointer; }        #bom-smart-fill-panel .week-chip small { color: rgba(0, 0, 0, .42); font-size: 10px; }        #bom-smart-fill-panel .week-chip.active { border-color: #087f74; background: #f0fdfa; color: #066a61; }        #bom-smart-fill-panel .week-chip.page::after { content: "当前页"; margin-left: 4px; padding: 0 4px; border-radius: 4px; background: #087f74; color: #fff; font-size: 9px; line-height: 13px; }        #bom-smart-fill-panel .week-chip.negative { border-color: rgba(180, 35, 24, .25); background: #fff6f5; }        #bom-smart-fill-panel .paste-zone {          width: 100%;          min-height: 84px;          border: 1.5px dashed rgba(0, 0, 0, .16);          border-radius: 14px;          padding: 14px 12px;          background: #fbfbfb;          color: rgba(0, 0, 0, .82);          outline: none;          display: flex;          flex-direction: column;          align-items: center;          justify-content: center;          gap: 6px;          text-align: center;          transition: background .15s ease, border-color .15s ease, transform .15s ease;        }        #bom-smart-fill-panel .paste-zone:focus,        #bom-smart-fill-panel .paste-zone--active {          background: rgba(243, 160, 76, .08);          border-color: #e58522;        }        #bom-smart-fill-panel .paste-zone .paste-icon {          width: 30px;          height: 30px;          border-radius: 9px;          background: transparent;          color: rgba(0, 0, 0, .46);          display: inline-flex;          align-items: center;          justify-content: center;        }        #bom-smart-fill-panel .paste-zone strong {          color: rgba(0, 0, 0, .84);          font-size: 13px;          font-weight: 600;        }        #bom-smart-fill-panel .paste-zone span {          color: rgba(0, 0, 0, .42);          font-size: 11px;        }        #bom-smart-fill-panel .paste-zone.has-data {          min-height: 64px;          padding: 14px 12px;        }        #bom-smart-fill-panel .paste-zone.has-data strong {          font-size: 13px;        }        #bom-smart-fill-panel .paste-zone.has-data > span:not(.paste-icon) {          display: none;        }        #bom-smart-fill-panel .paste-zone.has-data .paste-icon {          width: 26px;          height: 26px;          color: #37b63b;        }        #bom-smart-fill-panel textarea {          outline: none;        }        #bom-smart-fill-panel .preview-shell { flex: 1 1 auto; min-height: 0; padding: 0 16px 10px; overflow: hidden; display: flex; flex-direction: column; }        #bom-smart-fill-panel .preview-meta { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }        #bom-smart-fill-panel .status-badge { display: flex; align-items: center; gap: 6px; color: rgba(0, 0, 0, .52); font-size: 12px; min-height: 18px; }        #bom-smart-fill-panel .status-badge b { color: rgba(0, 0, 0, .82); font-weight: 600; }        #bom-smart-fill-panel .read-dot { width: 18px; height: 18px; border-radius: 999px; background: rgba(55, 182, 59, .18); color: #37b63b; display: inline-flex; align-items: center; justify-content: center; font-size: 12px; line-height: 1; }        #bom-smart-fill-panel .status-badge--pop { animation: bomBadgePop .28s ease; }        #bom-smart-fill-panel .preview-label { color: rgba(0, 0, 0, .36); font-size: 11px; }        #bom-smart-fill-panel .preview { min-height: 180px; flex: 1 1 auto; overflow: hidden; display: flex; flex-direction: column; background: #fff; border: .5px solid rgba(0, 0, 0, .08); border-radius: 10px; }        #bom-smart-fill-panel .empty { color: rgba(0, 0, 0, .42); padding: 16px; font-size: 12px; }        #bom-smart-fill-panel .summary { flex: 0 0 auto; padding: 9px 10px 8px; border-bottom: .5px solid rgba(0, 0, 0, .06); background: #f8fafc; }        #bom-smart-fill-panel .summary-title { margin-bottom: 6px; color: rgba(0, 0, 0, .58); font-size: 10.5px; font-weight: 600; }        #bom-smart-fill-panel .summary-equation { display: grid; grid-template-columns: minmax(48px, 1.1fr) 8px minmax(44px, 1fr) 8px minmax(40px, .9fr) 8px minmax(38px, .85fr) 8px minmax(38px, .85fr) 8px minmax(38px, .85fr); gap: 2px; align-items: stretch; }        #bom-smart-fill-panel .summary-card { min-width: 0; min-height: 34px; padding: 5px 6px; border: .5px solid rgba(0, 0, 0, .08); border-radius: 7px; background: #fff; }        #bom-smart-fill-panel .summary-card--total { border-color: rgba(8, 127, 116, .24); background: #f0fdfa; }        #bom-smart-fill-panel .summary-card span { display: block; color: rgba(0, 0, 0, .46); font-size: 9.5px; line-height: 1.15; }        #bom-smart-fill-panel .summary-card strong { display: block; margin-top: 2px; color: rgba(0, 0, 0, .82); font-size: 12px; line-height: 1.15; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }        #bom-smart-fill-panel .summary-card--total strong { color: #087f74; }        #bom-smart-fill-panel .summary-op { display: inline-flex; align-items: center; justify-content: center; color: #087f74; font-size: 12px; font-weight: 800; line-height: 1; }        #bom-smart-fill-panel .table-scroll { min-height: 120px; flex: 1 1 auto; overflow: auto; }        #bom-smart-fill-panel .table-caption { display: none; }        #bom-smart-fill-panel table { width: 100%; min-width: 620px; border-collapse: collapse; font-size: 11.5px; }        #bom-smart-fill-panel th, #bom-smart-fill-panel td { border-bottom: .5px solid rgba(0, 0, 0, .06); padding: 7px 8px; text-align: left; white-space: nowrap; }        #bom-smart-fill-panel th { background: rgba(0, 0, 0, .06); position: sticky; top: 0; color: rgba(0, 0, 0, .52); font-weight: 500; }        #bom-smart-fill-panel tbody tr:nth-child(even) { background: rgba(0, 0, 0, .03); }        #bom-smart-fill-panel .raw-table td { max-width: 150px; overflow: hidden; text-overflow: ellipsis; }        #bom-smart-fill-panel .row-index { width: 38px; color: rgba(0, 0, 0, .52); text-align: right; }        #bom-smart-fill-panel .bottom { flex: 0 0 auto; padding: 12px 16px 14px; border-top: .5px solid rgba(0, 0, 0, .06); }        #bom-smart-fill-panel .fill-button { width: 100%; height: 40px; border: 0; border-radius: 10px; background: #087f74; color: #fff; font-size: 13px; font-weight: 700; display: flex; align-items: center; justify-content: center; gap: 8px; box-shadow: 0 8px 18px rgba(8, 127, 116, .22); }        #bom-smart-fill-panel .fill-button:hover:not(:disabled) { background: #066a61; }        #bom-smart-fill-panel .fill-button.success { background: #087f74; box-shadow: 0 8px 18px rgba(8, 127, 116, .18); }        #bom-smart-fill-panel .fill-button.error { background: #e65c53; }        #bom-smart-fill-panel .spinner { width: 14px; height: 14px; border: 2px solid rgba(255,255,255,.45); border-top-color: #fff; border-radius: 999px; animation: bomSpin .75s linear infinite; }        #bom-smart-fill-panel .status { min-height: 18px; margin-top: 8px; color: rgba(0, 0, 0, .42); font-size: 10.5px; text-align: center; white-space: pre-wrap; }        #bom-smart-fill-panel .ok { color: #067647; }        #bom-smart-fill-panel .warn { color: #b54708; }        #bom-smart-fill-panel .error { color: #b42318; }        #bom-smart-fill-panel .footer { color: rgba(0, 0, 0, .36); font-size: 10.5px; text-align: right; }        #bom-smart-fill-panel .footer a { color: #2563eb; text-decoration: none; }        #bom-smart-fill-panel .footer a:hover { text-decoration: underline; }        #bom-smart-fill-panel .desc-bar { display: grid; gap: 6px; padding: 0 16px 10px; }
        #bom-smart-fill-panel .desc-bar[hidden] { display: none; }
        #bom-smart-fill-panel .desc-bar-head { display: flex; align-items: baseline; gap: 8px; font-size: 12px; color: rgba(0, 0, 0, .78); }
        #bom-smart-fill-panel .desc-bar-head b { font-weight: 600; white-space: nowrap; }
        #bom-smart-fill-panel .desc-bar-scope { flex: 1; min-width: 0; font-size: 10.5px; color: rgba(0, 0, 0, .5); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        #bom-smart-fill-panel .desc-bar-row { display: flex; gap: 6px; align-items: center; }
        #bom-smart-fill-panel .desc-bar select { flex: 0 0 auto; min-height: 30px; border: 1px solid rgba(0, 0, 0, .14); border-radius: 7px; font: inherit; font-size: 11.5px; background: #fff; color: rgba(0, 0, 0, .78); padding: 0 4px; }
        #bom-smart-fill-panel .desc-bar input { flex: 1; min-width: 0; min-height: 30px; border: 1px solid rgba(0, 0, 0, .14); border-radius: 7px; padding: 0 8px; font: inherit; font-size: 11.5px; background: #fff; color: rgba(0, 0, 0, .78); }
        #bom-smart-fill-panel .desc-bar.uniform .desc-from, #bom-smart-fill-panel .desc-bar.uniform .desc-arrow { display: none; }
        #bom-smart-fill-panel .desc-arrow { flex: 0 0 auto; color: rgba(0, 0, 0, .42); font-size: 11px; }
        #bom-smart-fill-panel .target-desc { margin-top: 4px; padding: 3px 7px; border-radius: 6px; background: #fff7ed; color: #9a3412; font-size: 10.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        #bom-smart-fill-panel .eng-batch { display: none; padding: 0 18px 12px; }        #bom-smart-fill-panel .eng-batch.open { display: block; }        #bom-smart-fill-panel .eng-batch-head { display: flex; flex-direction: column; gap: 1px; margin-bottom: 6px; }        #bom-smart-fill-panel .eng-batch-head strong { font-size: 12px; color: rgba(0, 0, 0, .78); }        #bom-smart-fill-panel .eng-batch-head span { font-size: 10.5px; color: rgba(0, 0, 0, .42); }        #bom-smart-fill-panel .eng-batch-input { display: block; width: 100%; min-height: 64px; max-height: 160px; resize: vertical; border: 1px solid rgba(0, 0, 0, .14); border-radius: 8px; padding: 8px; font: inherit; font-size: 12px; background: #fff; color: rgba(0, 0, 0, .78); }        #bom-smart-fill-panel .eng-batch-actions { display: flex; gap: 8px; margin-top: 6px; }        #bom-smart-fill-panel .eng-batch-status { margin-top: 6px; font-size: 10.5px; color: rgba(0, 0, 0, .5); white-space: pre-wrap; }        @keyframes bomSpin { to { transform: rotate(360deg); } }        @keyframes bomBadgePop { 0% { transform: scale(.96); } 60% { transform: scale(1.04); } 100% { transform: scale(1); } }      </style>      <div class="head">        <div class="brand-logo">${logoHtml}</div>        <div class="title">          <strong>Timesheet Copilot</strong>          <span>用 Excel 批量填写 Timesheet ${APP_VERSION}</span>        </div>        <button class="close-btn" type="button" data-action="close" aria-label="关闭">×</button>      </div>      <div class="tools">        <button class="secondary-btn" type="button" data-action="rollforward">          <span class="action-icon data-icon" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg></span>          <span>沿用上周</span>        </button>        <button class="secondary-btn" type="button" data-action="template">          <span class="action-icon excel-icon" aria-hidden="true">            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v11"></path><path d="m7.5 9.5 4.5 4.5 4.5-4.5"></path><path d="M5 18.5h14"></path><path d="M5 20.5h14"></path></svg>          </span>          <span>下载模板</span>        </button>        <button class="icon-btn" type="button" data-action="undo" title="撤销上次填写" aria-label="撤销上次填写">          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"></path><path d="M3 3v5h5"></path></svg>        </button>        <button class="icon-btn" type="button" data-action="reset" title="强制重置本周（恢复到本次会话修改前）" aria-label="强制重置本周">          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 1 3.5 7.1"></path><path d="M3 21v-6h6"></path></svg>        </button>        <button class="icon-btn" type="button" data-action="engBatch" title="批量添加项目（编号）" aria-label="批量添加项目">          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"></path><path d="M5 12h14"></path></svg>        </button>      </div>      <div class="paste-wrap">        <div class="paste-zone" tabindex="0">          <span class="paste-icon" aria-hidden="true">            <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4H7.5A2.5 2.5 0 0 0 5 6.5V18a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V6.5A2.5 2.5 0 0 0 16.5 4H15"></path><path d="M9 4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V6H9z"></path><path d="M8.5 11h7"></path><path d="M8.5 15h5"></path></svg>          </span>          <strong>粘贴 Excel 数据</strong>          <span>复制后返回本页，或按 Ctrl+V</span>        </div>      </div>      <div class="desc-bar" hidden>
        <div class="desc-bar-head"><b>按通知改描述</b><span class="desc-bar-scope">粘贴宽表后填规则，自动改写宽表</span></div>
        <div class="desc-bar-row">
          <select class="desc-mode" aria-label="修改方式"><option value="replace">查找替换</option><option value="uniform">统一改成</option></select>
          <input class="desc-from" placeholder="旧文字" spellcheck="false">
          <span class="desc-arrow">→</span>
          <input class="desc-to" placeholder="新文字" spellcheck="false">
        </div>
      </div>
      <div class="week-bar" hidden></div>      <textarea spellcheck="false"></textarea>      <div class="eng-batch">        <div class="eng-batch-head"><strong>批量添加项目</strong><span>调用 TIM 自己的 Add Engagement，不提交工时</span></div>        <textarea class="eng-batch-input" spellcheck="false" placeholder="粘贴项目编号：一行一个，也支持逗号/空格分隔"></textarea>        <div class="eng-batch-actions">          <button class="secondary-btn" type="button" data-action="engAdd">加入项目清单</button>          <button class="secondary-btn" type="button" data-action="engClear">清空</button>        </div>        <div class="eng-batch-status"></div>      </div>      <div class="preview-shell">        <div class="preview-meta">          <div class="status-badge"><span>等待 Excel 数据</span></div>          <span class="preview-label">预览</span>        </div>        <div class="preview"></div>      </div>      <div class="bottom">        <button class="fill-button" type="button" data-action="fill">          <span>一键填入 Timesheet 网页</span>        </button>        <div class="status"></div>        <div class="footer">遇到问题？<a href="https://teams.microsoft.com/l/chat/0/0?users=Yu.Xuan.Mao@cn.ey.com" target="_blank" rel="noopener noreferrer">联系开发者</a></div>      </div>      <div class="resize-grip" title="拖动调整面板大小" aria-hidden="true"><svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"><path d="M9 3 3 9"></path><path d="M9 6.5 6.5 9"></path></svg></div>    `;
      root.insertAdjacentHTML("beforeend", `<style>
        #bom-smart-fill-panel .field-check { padding: 0 16px 10px; max-height: 198px; overflow: auto; }
        #bom-smart-fill-panel .field-check[hidden] { display: none; }
        #bom-smart-fill-panel .field-check-head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; font-size: 12px; color: rgba(0, 0, 0, .78); }
        #bom-smart-fill-panel .field-check-head b { font-weight: 600; white-space: nowrap; }
        #bom-smart-fill-panel .field-check-state { flex: 1; min-width: 0; font-size: 11px; color: rgba(0, 0, 0, .52); }
        #bom-smart-fill-panel .field-check-state.ok { color: #067647; }
        #bom-smart-fill-panel .field-check-state.warn { color: #b54708; }
        #bom-smart-fill-panel .field-check-state.error { color: #b42318; }
        #bom-smart-fill-panel .field-check-head button { min-height: 26px; padding: 0 10px; font-size: 11px; border-radius: 8px; white-space: nowrap; }
        #bom-smart-fill-panel .field-issue { border: .5px solid rgba(0, 0, 0, .09); border-radius: 8px; padding: 6px 8px; margin-bottom: 6px; background: #fff; }
        #bom-smart-fill-panel .field-issue-head { font-size: 11.5px; color: rgba(0, 0, 0, .78); margin-bottom: 4px; }
        #bom-smart-fill-panel .field-issue-head code { background: #fff4e6; border-radius: 4px; padding: 0 4px; font-size: 11px; color: #9a3412; word-break: break-all; }
        #bom-smart-fill-panel .field-issue-body { display: flex; gap: 6px; align-items: center; }
        #bom-smart-fill-panel .field-issue select { flex: 1; min-width: 0; min-height: 28px; border: 1px solid rgba(0, 0, 0, .14); border-radius: 7px; font: inherit; font-size: 11.5px; background: #fff; color: rgba(0, 0, 0, .78); }
        #bom-smart-fill-panel .field-issue-note { color: rgba(0, 0, 0, .5); font-size: 10.5px; line-height: 1.4; }
        #bom-smart-fill-panel .field-issue-note.strong { color: #b42318; }
        #bom-smart-fill-panel .target-list { display: grid; gap: 6px; padding: 6px; }
        #bom-smart-fill-panel .target-item { border: .5px solid rgba(0, 0, 0, .09); border-radius: 8px; padding: 6px 8px; background: #fff; }
        #bom-smart-fill-panel .target-item.changed { border-color: rgba(8, 127, 116, .4); background: #f0fdfa; }
        #bom-smart-fill-panel .target-line { display: flex; align-items: center; gap: 8px; }
        #bom-smart-fill-panel .target-hours { min-width: 54px; font-weight: 700; color: #087f74; font-size: 12px; }
        #bom-smart-fill-panel .target-hours.negative { color: #b42318; }
        #bom-smart-fill-panel .target-name { flex: 1; min-width: 0; font-size: 11.5px; color: rgba(0, 0, 0, .78); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        #bom-smart-fill-panel .target-name code { background: #f2f4f7; border-radius: 4px; padding: 0 3px; }
        #bom-smart-fill-panel .target-days { color: rgba(0, 0, 0, .5); font-size: 10.5px; white-space: nowrap; }
        #bom-smart-fill-panel .target-line button { min-height: 26px; padding: 0 10px; border-radius: 7px; font-size: 11px; white-space: nowrap; }
        #bom-smart-fill-panel .target-editor { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-top: 6px; }
        #bom-smart-fill-panel .target-editor label { display: grid; gap: 2px; font-size: 10.5px; color: rgba(0, 0, 0, .5); }
        #bom-smart-fill-panel .target-editor select, #bom-smart-fill-panel .target-editor input { min-height: 26px; border: 1px solid rgba(0, 0, 0, .14); border-radius: 6px; font: inherit; font-size: 11.5px; padding: 0 4px; background: #fff; color: rgba(0, 0, 0, .78); }
        #bom-smart-fill-panel .target-editor .wide { grid-column: 1 / -1; }
        #bom-smart-fill-panel .target-note { font-size: 10.5px; color: #b42318; }
      </style>`);
      const pasteZone = root.querySelector(".paste-zone");
      const textarea = root.querySelector("textarea");
      const preview = root.querySelector(".preview");
      const status = root.querySelector(".status");
      const statusBadge = root.querySelector(".status-badge");
      const fillButton = root.querySelector(".fill-button");
      const head = root.querySelector(".head");
      const weekBar = root.querySelector(".week-bar");
      const descBar = root.querySelector(".desc-bar");
      const descModeEl = root.querySelector(".desc-mode");
      const descFromEl = root.querySelector(".desc-from");
      const descToEl = root.querySelector(".desc-to");
      const descScopeEl = root.querySelector(".desc-bar-scope");
      const DESC_RULE_KEY = "bomCopilot.v1.1.descRule";
      let descRule = { mode: "replace", from: "", to: "" };
      let descRuleTimer = null;
      const engBatchBox = root.querySelector(".eng-batch");
      const engBatchInput = root.querySelector(".eng-batch-input");
      const engBatchStatusEl = root.querySelector(".eng-batch-status");
      const fieldCheck = document.createElement("div");
      fieldCheck.className = "field-check";
      fieldCheck.hidden = true;
      weekBar.after(fieldCheck);
      const descriptionCheck = createDescriptionCheck(root);
      const previewMeta = root.querySelector(".preview-meta");
      const viewSwitch = document.createElement("div");
      viewSwitch.className = "view-switch";
      viewSwitch.innerHTML = '<button type="button" class="view-btn active" data-view="plan">待应用</button><button type="button" class="view-btn" data-view="rows">本周全部行</button>';
      const previewLabel = previewMeta ? previewMeta.querySelector(".preview-label") : null;
      if (previewLabel) previewLabel.replaceWith(viewSwitch);
      else if (previewMeta) previewMeta.appendChild(viewSwitch);
      const sysErrorsEl = document.createElement("div");
      sysErrorsEl.className = "sys-errors";
      sysErrorsEl.hidden = true;
      preview.before(sysErrorsEl);
      const noticeBar = document.createElement("div");
      noticeBar.className = "notice-bar";
      noticeBar.hidden = true;
      head.after(noticeBar);

      function isNewerVersion(latest, current) {
        const parse = (text) => String(text || "").replace(/^[vV]/, "").split(".").map((part) => parseInt(part, 10) || 0);
        const a = parse(latest);
        const b = parse(current);
        for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
          if ((a[i] || 0) > (b[i] || 0)) return true;
          if ((a[i] || 0) < (b[i] || 0)) return false;
        }
        return false;
      }

      function showNotices() {
        const items = [];
        try {
          const update = window.__cpUpdate;
          if (update && update.latest && isNewerVersion(update.latest, APP_VERSION)) {
            items.push({ id: `update-${update.latest}`, level: "warn", text: `检测到新版本 ${update.latest}，自动更新未完成。请关闭 TIM 窗口后重新双击快捷方式。` });
          }
        } catch {}
        if (Array.isArray(window.__cpNotices)) items.push(...window.__cpNotices);
        let seen = {};
        try { seen = JSON.parse(localStorage.getItem("bomCopilot.noticeSeen") || "{}"); } catch {}
        const visible = items.filter((item) => {
          if (!item || !item.text) return false;
          if (item.until && new Date(item.until).getTime() < Date.now()) return false;
          return !seen[item.id || String(item.text).slice(0, 16)];
        }).slice(0, 3);
        if (!visible.length) {
          noticeBar.hidden = true;
          noticeBar.innerHTML = "";
          return;
        }
        noticeBar.hidden = false;
        noticeBar.innerHTML = visible.map((item) => {
          const id = item.id || String(item.text).slice(0, 16);
          const level = item.level === "warn" ? "warn" : "";
          return `<div class="notice-row" data-notice-id="${escapeHtml(id)}"><span class="notice-level ${level}"></span><span class="notice-text">${escapeHtml(item.text)}</span>${item.url ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">详情</a>` : ""}<button type="button" data-notice-close="1" aria-label="关闭">×</button></div>`;
        }).join("");
        noticeBar.querySelectorAll("[data-notice-close]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const row = btn.closest(".notice-row");
            const id = row && row.dataset.noticeId;
            if (id) {
              try {
                const map = JSON.parse(localStorage.getItem("bomCopilot.noticeSeen") || "{}");
                map[id] = Date.now();
                localStorage.setItem("bomCopilot.noticeSeen", JSON.stringify(map));
              } catch {}
            }
            row?.remove();
            if (!noticeBar.querySelector(".notice-row")) noticeBar.hidden = true;
          });
        });
      }
      const noticesHandler = () => showNotices();
      window.addEventListener("timcopilot:notices", noticesHandler);
      showNotices();

      const tutorial = document.createElement("div");
      tutorial.className = "tutorial";
      tutorial.hidden = true;
      tutorial.innerHTML = `
        <div class="tutorial-card">
          <div class="tutorial-head"><strong>使用教程 · 批量修改工时</strong><button type="button" data-action="tutorialClose">知道啦</button></div>
          <div class="tutorial-step"><b>1. 准备修订宽表</b><p>从 Excel 复制修订后的明细（表头至少含 <code>EngCode</code>、<code>TransactionDate</code>、<code>ChargeHours</code>，建议含 <code>Time Type</code>、<code>Type</code>、<code>Activity</code>、<code>Description</code>、<code>Amend Status Desc</code>），回到本页粘贴到上方。面板会按周自动汇总成「本周修改」。</p><p>宽表里的 <code>Transfer Out</code> 是转出行（记负数）、<code>Transfer In</code> 是转入行（记正数），它们成对出现（TIM 里叫 Deleted / Current）。面板按「周 + 项目 + 活动 + 描述」把正负相加，得到这一周每一项最终应保留的工时：负数表示工时换到了别处，页面里没有这一项的旧行时无需处理，不会去改别的项目/活动。</p></div>
          <div class="tutorial-step"><b>2. 设置描述规则</b><p>在「按通知改描述」里选「查找替换」或「统一改成」，填好旧文字/新文字。预览会标出要改描述的行；描述只改页面上已经有的行，工时数字不变。</p></div>
          <div class="tutorial-step"><b>3. 一键开始处理</b><p>点右上角 <code>⋯</code> → <code>批量修改工时（历史周 + 描述）</code>，面板切成左右两栏，点「一键开始处理」。它会逐周跳转、自动把改动填进页面，并在 TIM 表格里高亮改过的行。</p></div>
          <div class="tutorial-step"><b>4. 人工保存</b><p>每一周填好后，请在 TIM 里自己点「保存」。面板每 6 秒只读读回核对，检测到保存后自动前往下一周；中途想停就点「停止自动处理」。</p></div>
          <div class="tutorial-step"><b>5. 收尾确认</b><p>全部周都显示「已生效」后，在 TIM 里确认总工时并提交。Copilot 从不代你保存或提交，改动只在浏览器页面里。</p></div>
          <div class="tutorial-step"><b>6. 模板与更新</b><p><code>⋯</code> → <code>下载模板</code> 的 Excel 里有「宽表流水」页，可直接按行填日期和小时；<code>⋯</code> → <code>检查更新</code> 让 Copilot 在后台自动更新到最新版。</p></div>
          <div class="tutorial-tip">提示：Processed 的周通常可以直接改；保存不了时先在 TIM 里重新打开该周再保存。切周或刷新页面后面板会自动恢复，宽表和规则都不会丢。</div>
        </div>`;
      root.appendChild(tutorial);

      let updatePollTimer = null;
      function applyUpdateResult(res) {
        if (!res) return;
        if (res.ok === false) setStatus(`检查更新失败：${res.error || "网络不可用"}`, "warn");
        else if (res.updated) setStatus(`已自动更新到 ${res.latest || "新版本"}（面板已刷新）。`, "ok");
        else setStatus(`已是最新版本 ${res.latest || APP_VERSION}。`, "ok");
      }
      function checkUpdate() {
        let askAt = 0;
        try {
          askAt = Date.now();
          localStorage.setItem("bomCopilot.updateAsk", String(askAt));
        } catch {
          setStatus("浏览器禁止了本地存储，无法请求后台检查更新。", "warn");
          return;
        }
        setStatus("正在通过后台检查更新…", "");
        const started = Date.now();
        if (updatePollTimer) clearInterval(updatePollTimer);
        updatePollTimer = setInterval(() => {
          let res = null;
          try { res = JSON.parse(localStorage.getItem("bomCopilot.updateResult") || "null"); } catch {}
          if (res && Number(res.at) >= askAt - 2000) {
            clearInterval(updatePollTimer);
            updatePollTimer = null;
            try { localStorage.removeItem("bomCopilot.updateResult"); localStorage.removeItem("bomCopilot.updateAsk"); } catch {}
            applyUpdateResult(res);
            return;
          }
          if (Date.now() - started > 30000) {
            clearInterval(updatePollTimer);
            updatePollTimer = null;
            try { localStorage.removeItem("bomCopilot.updateAsk"); } catch {}
            setStatus("检查更新超时：后台没有响应。请确认是通过桌面快捷方式打开的 Copilot 窗口。", "warn");
          }
        }, 800);
      }
      const rowStyle = document.createElement("style");
      rowStyle.textContent = `
        #bom-smart-fill-panel .view-switch { display: inline-flex; gap: 2px; padding: 2px; border-radius: 8px; background: rgba(0,0,0,.05); }
        #bom-smart-fill-panel .view-btn { min-height: 22px; padding: 0 8px; border: 0; border-radius: 6px; background: transparent; color: rgba(0,0,0,.5); font: inherit; font-size: 10.5px; font-weight: 600; }
        #bom-smart-fill-panel .view-btn.active { background: #fff; color: #087f74; box-shadow: 0 1px 3px rgba(0,0,0,.12); }
        #bom-smart-fill-panel .sys-errors { flex: 0 0 auto; margin-bottom: 8px; border: 1px solid rgba(180,35,24,.28); background: #fff6f5; border-radius: 10px; padding: 8px 10px; max-height: 150px; overflow: auto; }
        #bom-smart-fill-panel .sys-error + .sys-error { margin-top: 6px; border-top: .5px dashed rgba(180,35,24,.25); padding-top: 6px; }
        #bom-smart-fill-panel .sys-error-text { color: #b42318; font-size: 11.5px; line-height: 1.4; word-break: break-word; white-space: pre-wrap; }
        #bom-smart-fill-panel .sys-error-meta { color: rgba(180,35,24,.6); font-size: 10px; margin-top: 2px; }
        #bom-smart-fill-panel .sys-error-actions { display: flex; gap: 6px; margin-top: 8px; }
        #bom-smart-fill-panel .sys-error-actions button { min-height: 26px; padding: 0 10px; font-size: 11px; border-radius: 7px; background: #fff; }
        #bom-smart-fill-panel .rows-head { display: flex; justify-content: space-between; gap: 8px; align-items: baseline; padding: 8px 10px; border-bottom: .5px solid rgba(0,0,0,.06); background: #f8fafc; font-size: 10.5px; color: rgba(0,0,0,.55); }
        #bom-smart-fill-panel .rows-head b { color: rgba(0,0,0,.8); font-size: 12px; }
        #bom-smart-fill-panel .rows-list { display: grid; gap: 6px; padding: 6px; }
        #bom-smart-fill-panel .ts-row { border: .5px solid rgba(0,0,0,.1); border-radius: 8px; padding: 6px 8px; background: #fff; }
        #bom-smart-fill-panel .ts-row.row-error { border-color: rgba(180,35,24,.55); background: #fff6f5; }
        #bom-smart-fill-panel .ts-row.row-deleted { opacity: .45; }
        #bom-smart-fill-panel .ts-row-head { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }
        #bom-smart-fill-panel .ts-row-head .ts-row-total { font-size: 11px; color: rgba(0,0,0,.6); white-space: nowrap; }
        #bom-smart-fill-panel .ts-row-head .ts-row-total.zero { color: #b42318; font-weight: 700; }
        #bom-smart-fill-panel .ts-row-head .ts-row-state { flex: 1; min-width: 0; font-size: 10px; color: #087f74; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        #bom-smart-fill-panel .ts-row-head .ts-row-state.err { color: #b42318; }
        #bom-smart-fill-panel .ts-row-head button { min-height: 22px; padding: 0 7px; font-size: 10.5px; border-radius: 6px; }
        #bom-smart-fill-panel .ts-grid { display: grid; grid-template-columns: 58px 96px 1fr 1fr; gap: 5px; }
        #bom-smart-fill-panel .ts-grid label { display: grid; gap: 1px; font-size: 9.5px; color: rgba(0,0,0,.45); min-width: 0; }
        #bom-smart-fill-panel .ts-grid select, #bom-smart-fill-panel .ts-grid input { min-height: 24px; width: 100%; border: 1px solid rgba(0,0,0,.14); border-radius: 5px; font: inherit; font-size: 11px; padding: 0 3px; background: #fff; color: rgba(0,0,0,.78); min-width: 0; }
        #bom-smart-fill-panel .ts-grid .wide { grid-column: 1 / -1; }
        #bom-smart-fill-panel .ts-days { display: grid; grid-template-columns: repeat(7, 1fr); gap: 3px; margin-top: 4px; }
        #bom-smart-fill-panel .ts-days label { display: grid; gap: 1px; font-size: 9px; color: rgba(0,0,0,.45); text-align: center; }
        #bom-smart-fill-panel .ts-days input { min-height: 22px; width: 100%; border: 1px solid rgba(0,0,0,.12); border-radius: 5px; font: inherit; font-size: 11px; text-align: center; padding: 0; }
        #bom-smart-fill-panel .rows-actions { display: flex; gap: 8px; padding: 8px; border-top: .5px solid rgba(0,0,0,.06); background: #fff; }
        #bom-smart-fill-panel .rows-actions button { flex: 1; min-height: 30px; font-size: 12px; font-weight: 600; border-radius: 8px; }
        #bom-smart-fill-panel .rows-actions button[data-row-action="apply"]:not(:disabled) { background: #087f74; border-color: #087f74; color: #fff; }
        #bom-smart-fill-panel .rows-actions button:disabled { opacity: .55; cursor: default; }
        #bom-smart-fill-panel .tools { position: relative; }
        #bom-smart-fill-panel .tools-hidden { display: none !important; }
        #bom-smart-fill-panel .tools-menu { position: absolute; right: 16px; top: 40px; z-index: 5; min-width: 196px; padding: 6px; border-radius: 10px; border: .5px solid rgba(0,0,0,.1); background: #fff; box-shadow: 0 10px 28px rgba(16,24,40,.16); display: grid; gap: 2px; }
        #bom-smart-fill-panel .tools-menu[hidden] { display: none; }
        #bom-smart-fill-panel .tools-menu button { min-height: 30px; padding: 0 10px; border: 0; border-radius: 7px; background: transparent; text-align: left; font-size: 12px; color: rgba(0,0,0,.78); }
        #bom-smart-fill-panel .tools-menu button:hover { background: rgba(0,0,0,.05); }
        #bom-smart-fill-panel .notice-bar { margin: 0 16px 10px; display: grid; gap: 4px; }
        #bom-smart-fill-panel .notice-row { display: flex; align-items: center; gap: 6px; padding: 6px 8px; border-radius: 8px; background: #fffbeb; border: .5px solid rgba(181,71,8,.3); font-size: 11px; color: #92400e; }
        #bom-smart-fill-panel .notice-row a { color: #2563eb; text-decoration: none; white-space: nowrap; }
        #bom-smart-fill-panel .notice-row button { margin-left: auto; min-height: 20px; padding: 0 5px; border: 0; background: transparent; color: inherit; }
        #bom-smart-fill-panel .notice-level { width: 6px; height: 6px; border-radius: 999px; background: #d97706; flex: 0 0 6px; }
        #bom-smart-fill-panel .notice-level.warn { background: #b42318; }
        #bom-smart-fill-panel .tools-menu .menu-sep { height: 1px; background: rgba(0,0,0,.06); margin: 3px 2px; }
        #bom-smart-fill-panel .history-week { display: inline-flex; align-items: center; gap: 6px; margin-top: 6px; min-height: 28px; padding: 4px 10px; border-radius: 8px; background: #f0fdfa; border: .5px solid rgba(8,127,116,.24); color: #066a61; font-size: 11.5px; font-weight: 600; }
        #bom-smart-fill-panel .history-pick { display: flex; gap: 8px; margin-top: 8px; }
        #bom-smart-fill-panel .history-pick select { flex: 1 1 auto; min-width: 0; height: 34px; padding: 0 8px; border: 1px solid rgba(0,0,0,.11); border-radius: 10px; background: #fff; font: inherit; font-size: 12px; color: rgba(0,0,0,.78); }
        #bom-smart-fill-panel .history-pick .secondary-btn { flex: 0 0 auto; min-width: 96px; }
        #bom-smart-fill-panel .history-tip { margin-top: 6px; font-size: 10.5px; color: rgba(0,0,0,.45); line-height: 1.5; }
        #bom-smart-fill-panel .queue { display: grid; gap: 6px; margin-top: 8px; }
        #bom-smart-fill-panel .queue-empty { font-size: 10.5px; color: rgba(0,0,0,.45); line-height: 1.5; }
        #bom-smart-fill-panel .queue-tag { padding: 0 5px; border-radius: 999px; background: #fffbeb; border: .5px solid rgba(181,71,8,.3); color: #92400e; font-size: 9.5px; }
        #bom-smart-fill-panel .wizard { display: grid; gap: 8px; margin-top: 8px; }
        #bom-smart-fill-panel .wizard-head { display: flex; align-items: baseline; justify-content: space-between; }
        #bom-smart-fill-panel .wizard-head strong { font-size: 12px; color: rgba(0,0,0,.78); }
        #bom-smart-fill-panel .wizard-head span { font-size: 10.5px; color: rgba(0,0,0,.45); }
        #bom-smart-fill-panel .wizard-bar { height: 4px; border-radius: 999px; background: rgba(8,127,116,.12); overflow: hidden; }
        #bom-smart-fill-panel .wizard-bar i { display: block; height: 100%; background: #087f74; border-radius: 999px; transition: width .25s ease; }
        #bom-smart-fill-panel .wizard-focus { display: grid; gap: 6px; padding: 10px 12px; border: 1px solid rgba(8,127,116,.3); border-radius: 12px; background: #f7fdfc; }
        #bom-smart-fill-panel .wizard-focus.saved { border-color: rgba(6,118,71,.3); background: #f6fef9; }
        #bom-smart-fill-panel .wizard-focus.applied { border-color: rgba(181,71,8,.35); background: #fffdf7; }
        #bom-smart-fill-panel .wizard-focus-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
        #bom-smart-fill-panel .wizard-focus-head b { font-size: 12.5px; color: rgba(0,0,0,.82); }
        #bom-smart-fill-panel .wizard-chip { padding: 1px 6px; border-radius: 999px; font-size: 9.5px; }
        #bom-smart-fill-panel .wizard-chip.processed { background: #fffbeb; border: .5px solid rgba(181,71,8,.3); color: #92400e; }
        #bom-smart-fill-panel .wizard-chip.applied { background: #fff7ed; border: .5px solid rgba(181,71,8,.3); color: #b54708; }
        #bom-smart-fill-panel .wizard-chip.saved { background: #ecfdf3; border: .5px solid rgba(6,118,71,.3); color: #067647; }
        #bom-smart-fill-panel .wizard-pre { font-size: 11px; color: rgba(0,0,0,.55); }
        #bom-smart-fill-panel .wizard-pre.warn { color: #b54708; }
        #bom-smart-fill-panel .wizard-pre.ok { color: #067647; }
        #bom-smart-fill-panel .wizard-diff { display: grid; gap: 3px; padding: 6px 8px; border-radius: 8px; background: #fff; border: .5px solid rgba(0,0,0,.07); }
        #bom-smart-fill-panel .wizard-line { display: flex; align-items: baseline; gap: 6px; font-size: 11px; color: rgba(0,0,0,.6); min-width: 0; }
        #bom-smart-fill-panel .wizard-line code { font-size: 10.5px; color: rgba(0,0,0,.72); }
        #bom-smart-fill-panel .wizard-line span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        #bom-smart-fill-panel .wizard-line b { margin-left: auto; color: rgba(0,0,0,.78); white-space: nowrap; font-weight: 600; }
        #bom-smart-fill-panel .wizard-line.extra { color: rgba(0,0,0,.5); }
        #bom-smart-fill-panel .wizard-actions { display: flex; gap: 8px; align-items: center; }
        #bom-smart-fill-panel .wizard-primary { flex: 1; min-height: 32px; border: 0; border-radius: 9px; background: #087f74; color: #fff; font-size: 12.5px; font-weight: 700; }
        #bom-smart-fill-panel .wizard-primary:hover:not(:disabled) { background: #066a61; }
        #bom-smart-fill-panel .wizard-primary:disabled { background: rgba(0,0,0,.15); color: rgba(255,255,255,.9); }
        #bom-smart-fill-panel .wizard-hint { font-size: 10.5px; color: rgba(0,0,0,.45); line-height: 1.45; }
        #bom-smart-fill-panel .wizard-mark { border: 0; background: transparent; padding: 0; color: rgba(0,0,0,.4); font-size: 10.5px; text-decoration: underline; cursor: pointer; }
        #bom-smart-fill-panel .wizard-list { display: grid; gap: 4px; }
        #bom-smart-fill-panel .wizard-item { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border: .5px solid rgba(0,0,0,.08); border-radius: 8px; background: #fff; cursor: pointer; text-align: left; }
        #bom-smart-fill-panel .wizard-item.focus { border-color: rgba(8,127,116,.4); background: #f0fdfa; }
        #bom-smart-fill-panel .wizard-dot { flex: 0 0 auto; width: 16px; height: 16px; border-radius: 999px; display: inline-flex; align-items: center; justify-content: center; font-size: 10px; background: rgba(0,0,0,.06); color: rgba(0,0,0,.45); }
        #bom-smart-fill-panel .wizard-item.saved .wizard-dot { background: rgba(6,118,71,.12); color: #067647; }
        #bom-smart-fill-panel .wizard-item.applied .wizard-dot { background: rgba(181,71,8,.12); color: #b54708; }
        #bom-smart-fill-panel .wizard-item-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
        #bom-smart-fill-panel .wizard-item-main b { font-size: 11.5px; color: rgba(0,0,0,.75); font-weight: 600; }
        #bom-smart-fill-panel .wizard-item-main small { font-size: 10px; color: rgba(0,0,0,.45); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        #bom-smart-fill-panel .wizard-item-state { flex: 0 0 auto; font-size: 10px; color: rgba(0,0,0,.4); }
        #bom-smart-fill-panel .wizard-item.saved .wizard-item-state { color: #067647; }
        #bom-smart-fill-panel .wizard-item.applied .wizard-item-state { color: #b54708; }
        #bom-smart-fill-panel .autorun-bar { display: flex; gap: 8px; margin-top: 8px; }
        #bom-smart-fill-panel .autorun-bar .wizard-primary { min-height: 36px; font-size: 13px; }
        #bom-smart-fill-panel .autorun-bar .wizard-primary.stopping { background: #b42318; }
        #bom-smart-fill-panel .autorun-bar .wizard-primary.stopping:hover { background: #912018; }
        #bom-smart-fill-panel .autorun-note { margin-top: 5px; font-size: 10.5px; color: rgba(0,0,0,.45); line-height: 1.45; }
        #bom-smart-fill-panel .autorun-note.active { color: #066a61; font-weight: 600; }
        #bom-smart-fill-panel .work { display: contents; }
        #bom-smart-fill-panel .col { display: contents; }
        #bom-smart-fill-panel.two-col .work { display: flex; flex: 1 1 auto; min-height: 0; gap: 10px; padding: 0 16px 6px; }
        #bom-smart-fill-panel.two-col .col { display: flex; flex-direction: column; flex: 1 1 0; min-width: 0; min-height: 0; }
        #bom-smart-fill-panel.two-col .col-a { overflow-y: auto; overflow-x: hidden; padding-right: 2px; }
        #bom-smart-fill-panel.two-col .col-b { overflow: hidden; gap: 8px; }
        #bom-smart-fill-panel.two-col .col-b .preview-shell { flex: 1 1 auto; padding: 0; min-height: 0; }
        #bom-smart-fill-panel.two-col .col-b > .eng-batch { flex: 0 1 auto; max-height: 62%; overflow-y: auto; margin: 0; padding: 10px 12px; border: 1px solid rgba(0, 0, 0, .08); border-radius: 10px; background: #fff; }
        #bom-smart-fill-panel.two-col .col-a > .paste-wrap,
        #bom-smart-fill-panel.two-col .col-a > .desc-bar,
        #bom-smart-fill-panel.two-col .col-a > .week-bar,
        #bom-smart-fill-panel.two-col .col-a > .field-check,
        #bom-smart-fill-panel.two-col .col-a > .eng-batch { padding-left: 0; padding-right: 0; margin-left: 0; margin-right: 0; }
        #bom-smart-fill-panel.two-col .col-a > .paste-wrap { padding-top: 2px; }
        #bom-smart-fill-panel .tutorial { position: absolute; inset: 0; z-index: 7; background: rgba(255,255,255,.97); display: flex; align-items: stretch; justify-content: center; overflow: auto; }
        #bom-smart-fill-panel .tutorial[hidden] { display: none; }
        #bom-smart-fill-panel .tutorial-card { width: 100%; padding: 16px 18px 20px; display: grid; gap: 10px; align-content: start; }
        #bom-smart-fill-panel .tutorial-head { display: flex; align-items: center; gap: 8px; }
        #bom-smart-fill-panel .tutorial-head strong { font-size: 15px; color: rgba(0,0,0,.85); }
        #bom-smart-fill-panel .tutorial-head button { margin-left: auto; min-height: 28px; padding: 0 12px; font-size: 11.5px; border-radius: 8px; }
        #bom-smart-fill-panel .tutorial-step { border: .5px solid rgba(0,0,0,.08); border-radius: 10px; padding: 9px 11px; background: #fff; }
        #bom-smart-fill-panel .tutorial-step b { display: block; font-size: 12.5px; color: #066a61; margin-bottom: 3px; }
        #bom-smart-fill-panel .tutorial-step p { margin: 0; font-size: 11.5px; color: rgba(0,0,0,.62); line-height: 1.55; }
        #bom-smart-fill-panel .tutorial-step code { background: #f2f4f7; border-radius: 4px; padding: 0 4px; font-size: 11px; }
        #bom-smart-fill-panel .tutorial-tip { font-size: 11px; color: #92400e; background: #fffbeb; border: .5px solid rgba(181,71,8,.3); border-radius: 8px; padding: 7px 9px; line-height: 1.5; }
      `;
      root.appendChild(rowStyle);
      const toolsBar = root.querySelector(".tools");
      const moreBtn = document.createElement("button");
      moreBtn.className = "icon-btn";
      moreBtn.type = "button";
      moreBtn.title = "更多";
      moreBtn.setAttribute("aria-label", "更多");
      moreBtn.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"></circle><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"></circle><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"></circle></svg>';
      const moreMenu = document.createElement("div");
      moreMenu.className = "tools-menu";
      moreMenu.hidden = true;
      moreMenu.innerHTML = '<button type="button" data-menu-action="history">批量修改工时（历史周 + 描述）</button><div class="menu-sep"></div><button type="button" data-menu-action="template">下载模板</button><button type="button" data-menu-action="engBatch">批量加项目</button><div class="menu-sep"></div><button type="button" data-menu-action="tutorial">使用教程</button><button type="button" data-menu-action="update">检查更新</button>';
      toolsBar.appendChild(moreBtn);
      toolsBar.appendChild(moreMenu);
      ["template", "engBatch"].forEach((action) => {
        const btn = toolsBar.querySelector(`button[data-action="${action}"]`);
        if (btn) btn.classList.add("tools-hidden");
      });
      let lastClipboardText = "";
      let pendingDuplicateSignature = "";
      let pendingApplySignature = "";
      let pendingRollforward = false;
      let pendingReset = false;
      let pendingEngSignature = "";
      let currentPlan = null;
      let activeWeek = "";
      let persistTimer = null;
      let fieldBusy = false;
      let fieldTimer = null;
      let fieldCheckToken = 0;
      let pendingFieldIssues = [];
      let targetState = { expanded: new Set(), loading: new Set(), failed: new Set() };
      let dragMoveHandler = null;
      let dragUpHandler = null;

      function setStatus(message, kind = "") {
        status.className = `status ${kind}`;
        status.textContent = message;
      }

      function setEngBatchStatus(message, kind = "") {
        engBatchStatusEl.className = `eng-batch-status ${kind}`;
        engBatchStatusEl.textContent = message;
      }

      const RECT_KEY = "bomCopilot.v1.1.panelRect";
      let gripMoveHandler = null;
      let gripUpHandler = null;

      function hasTimesheetVm() {
        const appRoot = document.querySelector("#app");
        if (!appRoot || !appRoot.__vue__) return false;
        try { return Boolean(findTimesheetVm()); } catch { return false; }
      }

      function clampPanelRect(rect) {
        const margin = 16;
        const maxW = Math.max(320, window.innerWidth - margin);
        const maxH = Math.max(280, window.innerHeight - margin);
        const width = Math.min(Math.max(Math.min(380, maxW), Number(rect.width) || 0), maxW);
        const height = Math.min(Math.max(Math.min(440, maxH), Number(rect.height) || 0), maxH);
        const left = Math.min(Math.max(0, Number(rect.left) || 0), Math.max(0, window.innerWidth - width));
        const top = Math.min(Math.max(0, Number(rect.top) || 0), Math.max(0, window.innerHeight - height));
        return { left, top, width, height };
      }

      function currentPanelRect() {
        const rect = root.getBoundingClientRect();
        return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      }

      function applyPanelRect(rect) {
        const next = clampPanelRect(rect);
        root.style.left = `${next.left}px`;
        root.style.top = `${next.top}px`;
        root.style.width = `${next.width}px`;
        root.style.height = `${next.height}px`;
        root.style.right = "auto";
        root.style.bottom = "auto";
      }

      function storePanelRect() {
        try { localStorage.setItem(RECT_KEY, JSON.stringify(currentPanelRect())); } catch {}
      }

      function restorePanelRect() {
        let saved = null;
        try { saved = JSON.parse(localStorage.getItem(RECT_KEY) || "null"); } catch {}
        if (saved && typeof saved === "object" && Number(saved.width) > 0) applyPanelRect(saved);
      }

      function clampOnViewportChange() {
        if (!root.style.left) return;
        applyPanelRect(currentPanelRect());
      }

      function startResize(event) {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        const rect = root.getBoundingClientRect();
        const startX = event.clientX;
        const startY = event.clientY;
        root.style.left = `${rect.left}px`;
        root.style.top = `${rect.top}px`;
        root.style.width = `${rect.width}px`;
        root.style.height = `${rect.height}px`;
        root.style.right = "auto";
        root.style.bottom = "auto";
        gripMoveHandler = (moveEvent) => {
          const next = clampPanelRect({
            left: rect.left,
            top: rect.top,
            width: rect.width + (moveEvent.clientX - startX),
            height: rect.height + (moveEvent.clientY - startY),
          });
          root.style.left = `${next.left}px`;
          root.style.top = `${next.top}px`;
          root.style.width = `${next.width}px`;
          root.style.height = `${next.height}px`;
        };
        gripUpHandler = () => {
          document.removeEventListener("pointermove", gripMoveHandler, true);
          document.removeEventListener("pointerup", gripUpHandler, true);
          gripMoveHandler = null;
          gripUpHandler = null;
          storePanelRect();
        };
        document.addEventListener("pointermove", gripMoveHandler, true);
        document.addEventListener("pointerup", gripUpHandler, true);
      }

      function startDrag(event) {
        if (event.button !== 0 || event.target.closest("button,a")) return;
        const rect = root.getBoundingClientRect();
        const offsetX = event.clientX - rect.left;
        const offsetY = event.clientY - rect.top;
        root.style.left = `${rect.left}px`;
        root.style.top = `${rect.top}px`;
        root.style.right = "auto";
        root.style.bottom = "auto";
        root.style.width = `${rect.width}px`;
        root.style.height = `${rect.height}px`;
        dragMoveHandler = (moveEvent) => {
          const maxLeft = Math.max(0, window.innerWidth - root.offsetWidth);
          const maxTop = Math.max(0, window.innerHeight - root.offsetHeight);
          root.style.left = `${Math.min(Math.max(0, moveEvent.clientX - offsetX), maxLeft)}px`;
          root.style.top = `${Math.min(Math.max(0, moveEvent.clientY - offsetY), maxTop)}px`;
        };
        dragUpHandler = () => {
          document.removeEventListener("pointermove", dragMoveHandler, true);
          document.removeEventListener("pointerup", dragUpHandler, true);
          dragMoveHandler = null;
          dragUpHandler = null;
          storePanelRect();
        };
        document.addEventListener("pointermove", dragMoveHandler, true);
        document.addEventListener("pointerup", dragUpHandler, true);
        event.preventDefault();
      }

      function setReadBadge(rowCount = 0, colCount = 0) {
        statusBadge.innerHTML = rowCount ? `<span class="read-dot" aria-hidden="true">✓</span><span>已识别 <b>${rowCount}</b> 行数据 <b>${colCount}</b> 列</span>` : '<span>等待 Excel 数据</span>';
        statusBadge.classList.remove("status-badge--pop");
        void statusBadge.offsetWidth;
        statusBadge.classList.add("status-badge--pop");
      }

      function defaultFillLabel() {
        if (currentPlan && currentPlan.mode === "target") return "应用本周修改";
        if (currentPlan && currentPlan.mode === "delta") return "应用本周修改";
        if (currentPlan && currentPlan.mode === "absolute") return "覆盖填入本周";
        return "一键填入 Timesheet 网页";
      }

      function renderWeekBar() {
        const page = pageWeekInfo();
        if (!currentPlan || currentPlan.mode === "legacy" || !currentPlan.weeks || !currentPlan.weeks.length) {
          weekBar.hidden = true;
          weekBar.innerHTML = "";
          return;
        }
        if (page.weekEnd && currentPlan.weeks.some((week) => week.weekEnd === page.weekEnd)) {
          activeWeek = page.weekEnd;
        }
        const chips = [`<span class="week-info">当前页 <b>${escapeHtml(page.label)}</b></span>`];
        currentPlan.weeks.forEach((week) => {
          const isActive = week.weekEnd === activeWeek;
          const isPage = week.weekEnd === page.weekEnd;
          const isNet = week.mode === "target" || week.mode === "delta";
          const classes = ["week-chip", isActive ? "active" : "", isPage ? "page" : ""].filter(Boolean).join(" ");
          const count = isNet ? `${week.items.length} 项` : `${week.entries.length} 行`;
          let hours;
          if (week.mode === "target") {
            const writeH = round1(week.items.reduce((sum, item) => sum + Math.max(0, parseNumber(item.total)), 0));
            const outN = week.items.filter((item) => parseNumber(item.plus) <= 0.049).length;
            hours = `${writeH > 0.049 ? `保留 ${writeH.toFixed(1)}h` : "无需处理"}${outN ? ` · 转出 ${outN} 项` : ""}`;
          } else if (week.mode === "delta") {
            hours = `${week.total > 0 ? "+" : ""}${(week.total || 0).toFixed(1)}h`;
          } else {
            hours = `${(week.total || 0).toFixed(1)}h`;
          }
          chips.push(`<button class="${classes}" type="button" data-week="${escapeHtml(week.weekEnd)}" title="${escapeHtml(weekLabel(week.weekEnd))}${isPage ? "" : " · 点击切换到这一周"}"><span>${escapeHtml(weekLabel(week.weekEnd))}</span><small>${escapeHtml(count)} ${escapeHtml(hours)}</small></button>`);
        });
        weekBar.innerHTML = chips.join("");
        weekBar.hidden = false;
        weekBar.querySelectorAll("[data-week]").forEach((chip) => {
          chip.addEventListener("click", () => {
            const page = pageWeekInfo();
            const weekEnd = chip.dataset.week;
            if (weekEnd !== page.weekEnd) {
              const hit = historyWeeks().find((w) => w.weekEnd === weekEnd);
              if (!hit) {
                setStatus(`TIM 周列表里没读到 ${weekLabel(weekEnd)}，请在 TIM 里手动切过去。`, "warn");
                return;
              }
              setStatus(`正在切换到 ${weekLabel(weekEnd)}…面板会自动恢复，宽表和规则都会保留。`, "");
              jumpToWeek(hit.id);
              return;
            }
            activeWeek = weekEnd;
            pendingApplySignature = "";
            renderWeekBar();
            setFillState("idle");
            if (currentPlan && currentPlan.mode === "target") renderTargetPreview();
            setStatus(`已选当前页 ${weekLabel(weekEnd)}，可以应用。`, "ok");
          });
        });
      }

      function updatePlanFromText(text) {
        pendingApplySignature = "";
        targetState.expanded.clear();
        targetState.failed.clear();
        try {
          currentPlan = String(text || "").trim() ? buildPlan(text, descRuleTransform) : null;
        } catch {
          currentPlan = null;
        }
        if (currentPlan && currentPlan.weeks && currentPlan.weeks.length) {
          const page = pageWeekInfo();
          const found = currentPlan.weeks.find((week) => week.weekEnd === page.weekEnd);
          if (!found || !currentPlan.weeks.some((week) => week.weekEnd === activeWeek)) {
            activeWeek = found ? found.weekEnd : currentPlan.weeks[0].weekEnd;
          }
        } else {
          activeWeek = "";
        }
        renderWeekBar();
        refreshDescBar();
        if (currentPlan && currentPlan.mode === "target") renderTargetPreview();
        setFillState("idle");
        if (autorun.active) setTimeout(autorunStep, 300);
      }

      function descRuleTransform(rawDescription) {
        const raw = String(rawDescription == null ? "" : rawDescription);
        const to = String(descRule.to || "");
        if (!to.trim()) return { description: raw, from: "" };
        if (descRule.mode === "uniform") {
          const next = to.trim();
          if (normDesc(raw) === normDesc(next)) return { description: raw, from: "" };
          return { description: next, from: raw };
        }
        const from = String(descRule.from || "");
        if (!from || !raw.includes(from)) return { description: raw, from: "" };
        if (to && raw.includes(to)) return { description: raw, from: "" };
        return { description: raw.split(from).join(to), from: raw };
      }

      function loadDescRule() {
        try {
          const raw = JSON.parse(sessionStorage.getItem(DESC_RULE_KEY) || "null");
          if (raw && typeof raw === "object") {
            descRule = {
              mode: raw.mode === "uniform" ? "uniform" : "replace",
              from: String(raw.from || ""),
              to: String(raw.to || ""),
            };
          }
        } catch {}
        descModeEl.value = descRule.mode;
        descFromEl.value = descRule.from;
        descToEl.value = descRule.to;
        descBar.classList.toggle("uniform", descRule.mode === "uniform");
      }

      function storeDescRule() {
        try {
          sessionStorage.setItem(DESC_RULE_KEY, JSON.stringify(descRule));
        } catch {}
      }

      function scheduleDescPlanRebuild() {
        if (descRuleTimer) clearTimeout(descRuleTimer);
        descRuleTimer = setTimeout(() => {
          descRuleTimer = null;
          if (String(textarea.value || "").trim()) updatePlanFromText(textarea.value);
        }, 300);
      }

      function descPlanStats(week) {
        const out = { rows: 0, already: 0, missing: 0, conflict: 0 };
        let vm = null;
        try { vm = findTimesheetVm(); } catch {}
        const table = vm && Array.isArray(vm.$data.tableData) ? vm.$data.tableData : [];
        const claimed = new Set();
        (week.items || []).forEach((item) => {
          if (!String(item.description || "").trim()) return;
          if (!dayFields.some((day) => Math.abs(Number(item.netByDay && item.netByDay[day]) || 0) >= 0.05)) return;
          const pair = pairDescRow(table, item);
          if (!pair.row) {
            out.missing += 1;
            return;
          }
          if (normDesc(pair.row.description) === normDesc(item.description)) {
            out.already += 1;
            claimed.add(pair.row);
            return;
          }
          if (pair.ambiguous || claimed.has(pair.row)) {
            out.conflict += 1;
            return;
          }
          claimed.add(pair.row);
          out.rows += 1;
        });
        return out;
      }

      function refreshDescBar() {
        const hasPlan = Boolean(currentPlan && currentPlan.weeks && currentPlan.weeks.length);
        descBar.hidden = !hasPlan;
        if (!hasPlan) return;
        const page = pageWeekInfo();
        const week = currentPlan.weeks.find((item) => item.weekEnd === page.weekEnd);
        const parts = [];
        const hasNew = Boolean(String(descRule.to || "").trim());
        if (!hasNew) parts.push("填「新文字」后自动改写宽表（只动描述，工时不变）");
        if (descRule.mode === "replace" && !String(descRule.from || "").trim()) parts.push("查找替换还需要「旧文字」");
        if (!week) {
          parts.push(`当前页 ${weekLabel(page.weekEnd)} 不在宽表里`);
        } else {
          const stats = descPlanStats(week);
          if (stats.rows) parts.push(`${weekLabel(week.weekEnd)} · 将改 ${stats.rows} 行描述`);
          if (stats.already) parts.push(`已是目标 ${stats.already} 行`);
          if (stats.conflict) parts.push(`找到多行 ${stats.conflict} 项`);
          if (stats.missing) parts.push(`找不到 ${stats.missing} 项`);
          if (hasNew && !stats.rows && !stats.already && !stats.missing && !stats.conflict) parts.push(`${weekLabel(week.weekEnd)} · 没有可改的描述`);
        }
        descScopeEl.textContent = parts.join(" · ");
        descScopeEl.title = descScopeEl.textContent;
      }

      function persistInput(text) {
        if (persistTimer) clearTimeout(persistTimer);
        persistTimer = setTimeout(() => {
          persistTimer = null;
          try {
            if (String(text || "").trim()) sessionStorage.setItem(STORAGE_KEY, text);
            else sessionStorage.removeItem(STORAGE_KEY);
          } catch {}
        }, 300);
      }

      function restoreInput() {
        try {
          const saved = sessionStorage.getItem(STORAGE_KEY);
          if (saved && saved.trim() && looksLikeTimesheetClipboard(saved)) {
            applyClipboardText(saved, "上次数据");
            return;
          }
        } catch {}
        updatePlanFromText("");
      }

      function scheduleFieldCheck(text) {
        if (fieldTimer) clearTimeout(fieldTimer);
        fieldTimer = setTimeout(() => {
          fieldTimer = null;
          if (!hasTimesheetVm()) {
            fieldCheck.hidden = true;
            return;
          }
          runFieldCheck(text, { autoFix: false });
        }, 700);
      }

      async function runFieldCheck(text, options = {}) {
        const trimmed = String(text || "").trim();
        fieldCheckToken += 1;
        const token = fieldCheckToken;
        if (!trimmed) {
          pendingFieldIssues = [];
          fieldBusy = false;
          fieldCheck.hidden = true;
          fieldCheck.innerHTML = "";
          return null;
        }
        fieldBusy = true;
        fieldCheck.hidden = false;
        fieldCheck.innerHTML = '<div class="field-check-head"><b>字段体检</b><span class="field-check-state">正在按你的 TIM 清单核对…</span></div>';
        let result;
        try {
          result = await inspectSheet(trimmed);
        } catch (err) {
          result = {
            rows: [],
            issues: [],
            fixes: [],
            skipped: String(err && err.message || err),
            retryable: true
          };
        }
        if (token !== fieldCheckToken) return result;
        fieldBusy = false;
        if (!result.skipped && options.autoFix && result.fixes.length && textarea.value.trim() === trimmed) {
          applyFixesToText(result);
          return runFieldCheck(textarea.value, { autoFix: false });
        }
        pendingFieldIssues = result.issues.filter((issue) => issue.kind === "value");
        renderFieldCheck(result);
        return result;
      }

      function applyFixesToText(result) {
        const rows = result.rows.map((row) => row.slice());
        result.fixes.forEach((fix) => {
          if (rows[fix.rowIndex] && fix.colIndex >= 0) rows[fix.rowIndex][fix.colIndex] = fix.to;
        });
        const newText = sheetTextFromRows(rows);
        if (!newText.trim() || newText.trim() === textarea.value.trim()) return;
        textarea.value = newText;
        lastClipboardText = newText;
        pendingDuplicateSignature = "";
        updatePlanFromText(newText);
        renderRawGrid(newText);
        persistInput(newText);
        const sample = result.fixes.slice(0, 3).map((fix) => `${fix.field}「${fix.from || "空"}→${fix.to}」`).join("、");
        setStatus(`已自动修正 ${result.fixes.length} 处字段（${sample}${result.fixes.length > 3 ? " 等" : ""}），其余见下方体检。`, "ok");
      }

      function applyCellFix(rowIndex, colIndex, value) {
        const rows = splitSheetRows(textarea.value);
        if (!rows[rowIndex]) return;
        rows[rowIndex][colIndex] = value;
        const newText = sheetTextFromRows(rows);
        textarea.value = newText;
        lastClipboardText = newText;
        pendingDuplicateSignature = "";
        updatePlanFromText(newText);
        renderRawGrid(newText);
        persistInput(newText);
        runFieldCheck(newText, { autoFix: false });
      }

      function renderFieldCheck(result) {
        if (result.skipped) {
          const retry = result.retryable ? '<button type="button" data-field-action="retry">重试核对</button>' : "";
          fieldCheck.hidden = false;
          fieldCheck.innerHTML = `<div class="field-check-head"><b>字段体检</b><span class="field-check-state warn">${escapeHtml(result.skipped)}</span>${retry}</div>`;
          const retryButton = fieldCheck.querySelector('[data-field-action="retry"]');
          if (retryButton) retryButton.addEventListener("click", () => runFieldCheck(textarea.value, { autoFix: false }));
          return;
        }
        const issues = result.issues || [];
        const blocking = issues.filter((issue) => issue.kind === "value").length;
        const descs = issues.filter((issue) => issue.kind === "desc").length;
        const warns = issues.filter((issue) => issue.kind === "warn").length;
        const stateText = blocking ?
          `待修正 ${blocking} 处，处理完才能应用` :
          (descs ? `编号/活动与 TIM 一致；${descs} 条描述要改` : (warns ? `${warns} 条提醒` : "字段与 TIM 一致"));
        const stateClass = blocking ? "error" : (descs || warns ? "warn" : "ok");
        const head = `<div class="field-check-head"><b>字段体检</b><span class="field-check-state ${stateClass}">${escapeHtml(stateText)}</span>${blocking ? '<button type="button" data-field-action="auto">自动修正</button>' : ""}</div>`;
        const items = issues.slice(0, 12).map((issue) => {
          const title = `${issue.rowNo ? `第 ${issue.rowNo} 行 · ` : ""}${escapeHtml(issue.field || "字段")}`;
          if (issue.kind === "desc") {
            return `<div class="field-issue"><div class="field-issue-head">${title}</div><div class="field-issue-note strong">${escapeHtml(issue.note)}：${escapeHtml(String(issue.value || "").slice(0, 60))}</div></div>`;
          }
          if (issue.kind === "warn") {
            return `<div class="field-issue"><div class="field-issue-head">${title}</div><div class="field-issue-note">${escapeHtml(issue.note)}</div></div>`;
          }
          const options = issue.options || [];
          const select = options.length ?
            `<select data-fix="${issue.rowIndex}:${issue.colIndex}"><option value="">选择 TIM 里的有效值…</option>${options.map((option) => `<option value="${escapeHtml(option.value)}">${escapeHtml(option.label)}</option>`).join("")}</select>` :
            "";
          return `<div class="field-issue"><div class="field-issue-head">${title} ${issue.value ? `<code>${escapeHtml(String(issue.value))}</code>` : ""}</div><div class="field-issue-body">${select}<span class="field-issue-note">${escapeHtml(issue.note || "")}</span></div></div>`;
        }).join("");
        const more = issues.length > 12 ? `<div class="field-issue-note">还有 ${issues.length - 12} 条，先处理上面的。</div>` : "";
        fieldCheck.hidden = false;
        fieldCheck.innerHTML = head + items + more;
        fieldCheck.querySelectorAll("select[data-fix]").forEach((select) => {
          select.addEventListener("change", () => {
            if (!select.value) return;
            const [rowIndex, colIndex] = select.dataset.fix.split(":").map(Number);
            applyCellFix(rowIndex, colIndex, select.value);
          });
        });
        const autoButton = fieldCheck.querySelector('[data-field-action="auto"]');
        if (autoButton) autoButton.addEventListener("click", () => runFieldCheck(textarea.value, { autoFix: true }));
      }

      function tableWeekTotal() {
        try {
          const vm = findTimesheetVm();
          const rows = Array.isArray(vm.$data.tableData) ? vm.$data.tableData : [];
          return round1(rows.reduce((sum, row) => sum + (isBlankRow(row) ? 0 : dayFields.reduce((acc, day) => acc + parseNumber(row[day]), 0)), 0));
        } catch {
          return 0;
        }
      }

      function verifyAppliedWeek(result) {
        setTimeout(() => {
          try {
            const lost = (result.changeCells || []).filter((cell) => Math.abs(parseNumber(cell.row[cell.day]) - cell.to) >= 0.05);
            const lostDesc = (result.descChangeCells || []).filter((cell) => normDesc(cell.row.description) !== normDesc(cell.to));
            const actual = tableWeekTotal();
            const diff = round1(actual - result.expectedTotal);
            if (!lost.length && !lostDesc.length && Math.abs(diff) < 0.1) return;
            const parts = [];
            if (lost.length) parts.push(`${lost.length} 处修改没有留在页面上`);
            if (lostDesc.length) parts.push(`${lostDesc.length} 行描述没有留在页面上`);
            if (Math.abs(diff) >= 0.1) parts.push(`本周合计 ${actual.toFixed(1)}h，预期 ${result.expectedTotal.toFixed(1)}h`);
            setStatus(`注意：${parts.join("；")}。可能有字段没被 TIM 接受，先别保存，回到「字段体检」核对。`, "error");
          } catch {}
        }, 350);
      }

      function setFillState(stateName, text) {
        fillButton.disabled = stateName === "loading";
        fillButton.classList.toggle("success", stateName === "success");
        fillButton.classList.toggle("error", stateName === "error");
        if (stateName === "loading") {
          fillButton.innerHTML = '<span class="spinner"></span><span>正在填写...</span>';
        } else if (stateName === "success") {
          fillButton.innerHTML = '<span>已填写到页面</span>';
        } else if (stateName === "error") {
          fillButton.innerHTML = `<span>${escapeHtml(text || "填写失败，重试")}</span>`;
        } else if (stateName === "confirmDuplicate") {
          fillButton.innerHTML = '<span>确认仍然填入</span>';
        } else if (stateName === "confirmApply") {
          fillButton.innerHTML = '<span>确认应用修改</span>';
        } else {
          fillButton.innerHTML = `<span>${escapeHtml(defaultFillLabel())}</span>`;
        }
      }

      function renderPastePrompt() {
        pasteZone.classList.remove("has-data");
        pasteZone.innerHTML = '<span class="paste-icon" aria-hidden="true"><svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4H7.5A2.5 2.5 0 0 0 5 6.5V18a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V6.5A2.5 2.5 0 0 0 16.5 4H15"></path><path d="M9 4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V6H9z"></path><path d="M8.5 11h7"></path><path d="M8.5 15h5"></path></svg></span><strong>点击此处，然后按 Ctrl+V 粘贴</strong><span>支持带表头或不带表头的 Excel 区域</span>';
      }

      function columnName(index) {
        let n = index + 1;
        let text = "";
        while (n > 0) {
          const mod = (n - 1) % 26;
          text = String.fromCharCode(65 + mod) + text;
          n = Math.floor((n - mod) / 26);
        }
        return text;
      }

      function rowsFromText(text) {
        return String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter((line) => line.length).map((line) => splitLine(line));
      }

      function hasHeaderRow(rows) {
        const normalizedFirstRow = rows[0]?.map(normalizeHeader) || [];
        return normalizedFirstRow.some((header) => /timetype|^type$|engcode|engagement|project|activity|loc1|loc2|description|desc|thu|fri|mon|tue|wed|sat|sun|transactiondate|chargehours|weekend/.test(header));
      }

      function hasTimesheetHeader(rows) {
        const normalizedFirstRow = rows[0]?.map(normalizeHeader) || [];
        const hasEngCode = normalizedFirstRow.some((header) => /^engcode$|^engagement$|^engagementcode$|^project$|^projectcode$/.test(header));
        const hasActivity = normalizedFirstRow.some((header) => /^activity$|^activitycode$|^act$|^engagementactivitycode$/.test(header));
        const hasType = normalizedFirstRow.some((header) => /^timetype$|^time$|^type$|^engtype$|^engagementtype$/.test(header));
        const hasDated = normalizedFirstRow.some((header) => /^transactiondate$/.test(header)) && normalizedFirstRow.some((header) => /^chargehours$/.test(header));
        const dayCount = normalizedFirstRow.filter((header) => dayFromText(header)).length;
        return hasEngCode && (hasActivity || hasType || hasDated || dayCount > 0);
      }

      function hasTimesheetHours(row, startIndex) {
        return row.slice(startIndex, startIndex + 7).some((cell) => parseNumber(cell) > 0);
      }

      function looksLikeCompactTimesheetRow(row) {
        return Boolean(projectCodeFrom(row[0]) && row[1] && row.length >= 6 && hasTimesheetHours(row, 5));
      }

      function looksLikeTimesheetClipboard(text) {
        const rows = rowsFromText(text).filter((row) => row.some((cell) => String(cell || "").trim()));
        if (!rows.length) return false;
        if (hasTimesheetHeader(rows)) {
          if (parseDatedSheet(text).length) return true;
          return parseExcel(text).some((entry) => entry.engCode || Object.values(entry.hoursByDay).some((value) => parseNumber(value) > 0));
        }
        if (rows.some(looksLikeFullTemplateRow)) return true;
        return rows.some(looksLikeCompactTimesheetRow);
      }

      function rowHour(row, day) {
        return parseNumber(row?.hoursByDay ? row.hoursByDay[day] : row?.[day]);
      }

      function summarizeHours(rows) {
        const summary = {
          rows: rows.length,
          total: 0,
          weekday: 0,
          weekend: 0,
          byType: {
            P: 0,
            C: 0,
            N: 0
          },
          uniqueEngCodes: new Set(),
        };
        rows.forEach((row) => {
          if (row?.engCode) summary.uniqueEngCodes.add(String(row.engCode));
          dayFields.forEach((day) => {
            const hours = rowHour(row, day);
            summary.total += hours;
            if (day === "saturday" || day === "sunday") summary.weekend += hours;
            else summary.weekday += hours;
            const type = normalizeType(row?.type);
            if (Object.prototype.hasOwnProperty.call(summary.byType, type)) summary.byType[type] += hours;
          });
        });
        return summary;
      }

      function formatHours(value) {
        return Number(value || 0).toFixed(1);
      }

      function summaryHtml(rows, title = "填入前汇总") {
        if (!rows.length) return "";
        const summary = summarizeHours(rows);
        const card = (label, value, className = "") => `<div class="summary-card ${className}"><span>${label}</span><strong>${value}</strong></div>`;
        return `        <div class="summary">          <div class="summary-title">${escapeHtml(title)}（${summary.rows} 行，${summary.uniqueEngCodes.size} 个 EngCode）</div>          <div class="summary-equation" aria-label="总小时等于工作日加周末，等于 P 加 C 加 N">            ${card("总小时", formatHours(summary.total), "summary-card--total")}            <span class="summary-op" aria-hidden="true">=</span>            ${card("工作日", formatHours(summary.weekday))}            <span class="summary-op" aria-hidden="true">+</span>            ${card("周末", formatHours(summary.weekend))}            <span class="summary-op" aria-hidden="true">=</span>            ${card("P 小时", formatHours(summary.byType.P))}            <span class="summary-op" aria-hidden="true">+</span>            ${card("C 小时", formatHours(summary.byType.C))}            <span class="summary-op" aria-hidden="true">+</span>            ${card("N 小时", formatHours(summary.byType.N))}          </div>        </div>      `;
      }

      function fillSignature(rows) {
        return rows.map((row) => [row.type, row.engCode, row.activity, ...dayFields.map((day) => row[day] || ""), ].join("|")).join("\n");
      }

      function duplicateKey(row) {
        return `${String(row?.engCode || "").trim()}|${String(row?.activity || "").trim()}`;
      }

      function detectDuplicateHours(rows) {
        const vm = findTimesheetVm();
        const existingRows = Array.isArray(vm.$data.tableData) ? vm.$data.tableData : [];
        if (!existingRows.length) return [];
        const labels = Object.fromEntries(currentWeekLabels().map((item) => [item.day, item.label]));
        const existingByKey = new Map();
        existingRows.forEach((row, index) => {
          const key = duplicateKey(row);
          if (key === "|") return;
          if (!existingByKey.has(key)) existingByKey.set(key, []);
          existingByKey.get(key).push({
            row,
            index
          });
        });
        const duplicates = [];
        rows.forEach((row, rowIndex) => {
          const matches = existingByKey.get(duplicateKey(row)) || [];
          matches.forEach(({
            row: existing,
            index
          }) => {
            dayFields.forEach((day) => {
              if (rowHour(row, day) > 0 && rowHour(existing, day) > 0) {
                duplicates.push({
                  rowIndex: rowIndex + 1,
                  existingIndex: index + 1,
                  engCode: row.engCode,
                  activity: row.activity,
                  day,
                  label: labels[day] || day,
                  newHours: rowHour(row, day),
                  existingHours: rowHour(existing, day),
                });
              }
            });
          });
        });
        return duplicates;
      }

      function duplicateMessage(duplicates) {
        const sample = duplicates.slice(0, 3).map((item) => `${item.engCode}/${item.activity} ${item.label}`).join("；");
        const suffix = duplicates.length > 3 ? ` 等 ${duplicates.length} 处` : ` ${duplicates.length} 处`;
        return `可能重复：页面已有相同 EngCode + Activity + 日期小时（${sample}${suffix}）。确认无误后再点一次。`;
      }

      function targetBase(item) {
        return {
          timeType: item.timeType,
          type: item.type,
          engCode: item.engCode,
          activity: item.activity,
          description: item.description,
        };
      }

      function targetDesired(item) {
        return Object.assign(targetBase(item), item.override || {});
      }

      function activeTargetWeek() {
        if (!currentPlan || currentPlan.mode !== "target") return null;
        return currentPlan.weeks.find((week) => week.weekEnd === activeWeek) || currentPlan.weeks[0] || null;
      }

      function engsForType(myEng, type) {
        const out = [];
        myEng.byCode.forEach((hits) => {
          const hit = hits.find((entry) => entry.type === type);
          if (hit) out.push(hit);
        });
        out.sort((a, b) => String(a.code).localeCompare(String(b.code)));
        return out;
      }

      function targetEditorHtml(item, index, desired) {
        const myEng = state.myEng;
        const engsReady = myEng.byCode.size > 0;
        const fieldAttr = (field) => `data-target-field="${field}" data-target-index="${index}"`;
        const typeOptions = ["P", "C", "N"].map((type) => `<option value="${type}" ${desired.type === type ? "selected" : ""}>${escapeHtml(TYPE_LABELS[type] || type)}</option>`).join("");
        const engs = engsReady ? engsForType(myEng, desired.type) : [];
        const engFallback = !engs.some((hit) => hit.code === String(desired.engCode)) ? `<option value="${escapeHtml(desired.engCode)}" selected>${escapeHtml(desired.engCode)}（当前值）</option>` : "";
        const engOptions = engFallback + engs.map((hit) => `<option value="${escapeHtml(hit.code)}" ${String(desired.engCode) === hit.code ? "selected" : ""}>${escapeHtml(hit.code)} — ${escapeHtml(hit.name || "(无名称)")}</option>`).join("");
        const lookup = state.cache.lookups.get(`${desired.type}:${desired.engCode}`);
        const activities = Array.isArray(lookup && lookup.engActivities) ? lookup.engActivities : [];
        const actCodes = activities.map((act) => String(act.code || act.name || "").trim()).filter(Boolean);
        const actFallback = !actCodes.includes(String(desired.activity)) ? `<option value="${escapeHtml(desired.activity)}" selected>${escapeHtml(desired.activity)}（当前值）</option>` : "";
        const actOptions = actFallback + activities.map((act) => {
          const code = String(act.code || act.name || "").trim();
          if (!code) return "";
          const desc = act.description ? ` — ${String(act.description).slice(0, 40)}` : "";
          return `<option value="${escapeHtml(code)}" ${String(desired.activity) === code ? "selected" : ""}>${escapeHtml(code + desc)}</option>`;
        }).join("");
        const timeTypes = currentTimeTypes();
        const ttFallback = !timeTypes.some((tt) => tt.value === String(desired.timeType)) ? `<option value="${escapeHtml(desired.timeType)}" selected>${escapeHtml(desired.timeType)}（当前值）</option>` : "";
        const ttOptions = ttFallback + timeTypes.map((tt) => `<option value="${escapeHtml(tt.value)}" ${String(desired.timeType) === tt.value ? "selected" : ""}>${escapeHtml(tt.value)} — ${escapeHtml(tt.label)}</option>`).join("");
        const descRule = descriptionMatcher();
        const descBad = Boolean(desired.description) && Boolean(descRule) && !descRule.test(String(desired.description));
        const note = !engsReady ? "正在读取你的 engagement 清单…" : (!lookup ? "正在读取活动清单…" : (descBad ? "描述里有 TIM 不允许的字符，保存会报错。" : ""));
        return `<div class="target-editor">
          <label>Type<select ${fieldAttr("type")}>${typeOptions}</select></label>
          <label>Time Type<select ${fieldAttr("timeType")}>${ttOptions}</select></label>
          <label>Engagement<select ${fieldAttr("engCode")}>${engOptions}</select></label>
          <label>Activity<select ${fieldAttr("activity")}>${actOptions}</select></label>
          <label class="wide">Description<input type="text" value="${escapeHtml(desired.description || "")}" ${fieldAttr("description")} spellcheck="false"></label>
          ${note ? `<div class="target-note wide">${escapeHtml(note)}</div>` : ""}
          <button type="button" class="wide" data-target-action="reset" data-target-index="${index}">改回原来的项目/活动</button>
        </div>`;
      }

      function targetItemHtml(week, item, index) {
        const desired = targetDesired(item);
        const key = `${week.weekEnd}:${index}`;
        const expanded = targetState.expanded.has(key);
        const changed = Boolean(item.override && Object.keys(item.override).length);
        const labels = Object.fromEntries(currentWeekLabels().map((entry) => [entry.day, entry.label]));
        const outOnly = parseNumber(item.plus) <= 0.049;
        const days = dayFields
          .filter((day) => Math.abs(item.netByDay[day] || 0) >= 0.05)
          .map((day) => `${labels[day] || day} ${item.netByDay[day] > 0 ? "+" : ""}${round1(item.netByDay[day]).toFixed(1)}`)
          .join(" · ") + (outOnly ? " · 转出记录（工时换到别处）" : "");
        const plus = item.plus > 0.049 ? `<span class="target-hours">+${item.plus.toFixed(1)}h</span>` : "";
        const minus = item.minus < -0.049 ? `<span class="target-hours negative" title="转出：工时已换到别的 code/活动（转入记录可能在同周、也可能在别的周）；页面还有这一项的旧行就扣掉，没有就无需处理">${item.minus.toFixed(1)}h</span>` : "";
        const descFrom = String(item.descriptionFrom || "");
        const descLine = descFrom ? `<div class="target-desc" title="${escapeHtml(descFrom)} → ${escapeHtml(item.description || "")}">描述改成：${escapeHtml(clipText(descFrom))} → ${escapeHtml(clipText(item.description || ""))}</div>` : "";
        return `<div class="target-item ${changed ? "changed" : ""}">
          <div class="target-line">
            ${plus}${minus}
            <span class="target-name" title="${escapeHtml(desired.description || "")}"><code>${escapeHtml(desired.engCode)}</code> · ${escapeHtml(desired.activity)} · ${escapeHtml(desired.type)}/${escapeHtml(desired.timeType)}${changed ? " · 已换成" : ""}</span>
            <span class="target-days">${escapeHtml(days)}</span>
            <button type="button" data-target-action="edit" data-target-index="${index}">${expanded ? "收起" : "换项目/活动"}</button>
          </div>
          ${descLine}
          ${expanded ? targetEditorHtml(item, index, desired) : ""}
        </div>`;
      }

      async function ensureTargetEditorData(week) {
        if (!targetState.expanded.size) return;
        let needRender = false;
        try {
          if (!state.myEng.byCode.size) {
            const myEng = await loadMyEngLists(false);
            needRender = myEng.byCode.size > 0;
          }
        } catch {}
        const pending = [];
        week.items.forEach((item, index) => {
          if (!targetState.expanded.has(`${week.weekEnd}:${index}`)) return;
          const desired = targetDesired(item);
          const key = `${desired.type}:${desired.engCode}`;
          if (state.cache.lookups.has(key) || targetState.loading.has(key) || targetState.failed.has(key)) return;
          targetState.loading.add(key);
          pending.push({
            key,
            type: desired.type,
            engCode: desired.engCode,
          });
        });
        if (pending.length) {
          await Promise.all(pending.map(async (job) => {
            try {
              await getLookup(job.type, job.engCode);
            } catch {
              targetState.failed.add(job.key);
            }
            targetState.loading.delete(job.key);
          }));
          needRender = true;
        }
        if (needRender && currentPlan && currentPlan.mode === "target" && activeTargetWeek() === week) renderTargetPreview();
      }

      function renderTargetPreview() {
        const week = activeTargetWeek();
        if (!week) return;
        if (activeWeek !== week.weekEnd) activeWeek = week.weekEnd;
        const page = pageWeekInfo();
        pasteZone.classList.add("has-data");
        pasteZone.innerHTML = '<span class="paste-icon" aria-hidden="true">✓</span><strong>修订数据已识别</strong>';
        setReadBadge(week.items.length, 7 + dayFields.length);
        const pageOk = week.weekEnd === page.weekEnd;
        const descStats = descPlanStats(week);
        const descNote = descStats.rows ? ` · 将改 ${descStats.rows} 行描述` : "";
        const writeH = round1(week.items.reduce((sum, item) => sum + Math.max(0, parseNumber(item.total)), 0));
        const outN = week.items.filter((item) => parseNumber(item.plus) <= 0.049).length;
        const head = `<div class="summary"><div class="summary-title">本周 ${week.items.length} 项${writeH > 0.049 ? ` · 写入 ${writeH.toFixed(1)}h` : ""}${outN ? ` · ${outN} 项转出记录（工时已换到别处）` : ""}${descNote}${pageOk ? " · 当前页一致" : ` · 当前页是 ${escapeHtml(weekLabel(page.weekEnd))}，先在 TIM 切到这一周`}</div></div>`;
        const items = week.items.slice(0, 60).map((item, index) => targetItemHtml(week, item, index)).join("");
        const more = week.items.length > 60 ? `<div class="empty">还有 ${week.items.length - 60} 项未显示</div>` : "";
        preview.innerHTML = `${head}<div class="table-scroll"><div class="target-list">${items}${more}</div></div>`;
        ensureTargetEditorData(week);
      }

      function targetUpdateOverride(item, field, value) {
        const base = targetBase(item);
        const trimmed = String(value == null ? "" : value).trim();
        item.override = item.override || {};
        if (trimmed === String(base[field] == null ? "" : base[field]).trim()) delete item.override[field];
        else item.override[field] = trimmed;
        if (field === "type" || field === "engCode") delete item.override.activity;
        if (!Object.keys(item.override).length) delete item.override;
      }

      preview.addEventListener("click", (event) => {
        const button = event.target.closest("[data-target-action]");
        if (!button || !preview.contains(button)) return;
        const week = activeTargetWeek();
        if (!week) return;
        const index = Number(button.dataset.targetIndex);
        const item = week.items[index];
        if (!item) return;
        const key = `${week.weekEnd}:${index}`;
        if (button.dataset.targetAction === "edit") {
          if (targetState.expanded.has(key)) targetState.expanded.delete(key);
          else targetState.expanded.add(key);
          renderTargetPreview();
          return;
        }
        if (button.dataset.targetAction === "reset") {
          delete item.override;
          pendingApplySignature = "";
          renderTargetPreview();
          setStatus("已改回原来的项目/活动，应用时按原样处理。", "");
        }
      });
      preview.addEventListener("change", (event) => {
        const control = event.target.closest("[data-target-field]");
        if (!control || !preview.contains(control)) return;
        const week = activeTargetWeek();
        if (!week) return;
        const index = Number(control.dataset.targetIndex);
        const item = week.items[index];
        if (!item) return;
        targetUpdateOverride(item, control.dataset.targetField, control.value);
        pendingApplySignature = "";
        renderTargetPreview();
        const desired = targetDesired(item);
        const changed = Boolean(item.override && Object.keys(item.override).length);
        if (changed) setStatus(`已换成：应用时写到 ${desired.engCode} · ${desired.activity}；页面上找得到旧行就先扣掉原工时，再写到新的项目/活动。`, "");
        else setStatus("字段已与原始数据一致。", "");
      });

      // ---- 本周全部行 / TIM 报错修正 ----
      let viewMode = "plan";
      const rowEdits = new Map();
      const rowDeletes = new Set();
      const rowLookupState = { loading: new Set(), failed: new Set(), lastEngLoad: 0 };
      let errorHookOriginals = null;

      function syncViewButtons() {
        viewSwitch.querySelectorAll(".view-btn").forEach((btn) => {
          btn.classList.toggle("active", btn.dataset.view === viewMode);
        });
      }

      function setView(mode) {
        viewMode = mode === "rows" ? "rows" : "plan";
        syncViewButtons();
        if (viewMode === "rows") renderRowsView();
        else renderRawGrid(textarea.value || "");
      }

      function pageRows() {
        const vm = findTimesheetVm();
        return Array.isArray(vm.$data.tableData) ? vm.$data.tableData : [];
      }

      function rowVal(row, field) {
        const patch = rowEdits.get(row);
        return patch && Object.prototype.hasOwnProperty.call(patch, field) ? patch[field] : row[field];
      }

      function rowTotalHours(row) {
        return dayFields.reduce((sum, day) => sum + parseNumber(rowVal(row, day)), 0);
      }

      function systemErrorTokens() {
        const tokens = new Set();
        state.systemErrors.forEach((entry) => {
          const text = String(entry.text || "");
          text.replace(/[“"'‘]([^“”"'‘’]{2,40})[”"'’]/g, (match, inner) => {
            tokens.add(String(inner).trim());
            return match;
          });
          (text.match(/\b\d{5,9}\b/g) || []).forEach((token) => tokens.add(token));
          (text.match(/\b(?:TRDA|SG)\b|[A-Z]{3,6}/g) || []).forEach((token) => tokens.add(token));
        });
        return [...tokens].filter((token) => token && token.length >= 2);
      }

      function rowHitTokens(row, tokens) {
        if (!tokens.length) return false;
        const hay = [rowVal(row, "engCode"), rowVal(row, "activity"), rowVal(row, "description")]
          .map((value) => String(value == null ? "" : value).toLowerCase())
          .join("\n");
        return tokens.some((token) => hay.includes(String(token).toLowerCase()));
      }

      function renderSystemErrors() {
        if (!state.systemErrors.length) {
          sysErrorsEl.hidden = true;
          sysErrorsEl.innerHTML = "";
          return;
        }
        sysErrorsEl.hidden = false;
        const blocks = state.systemErrors.slice(-4).map((entry) => `<div class="sys-error"><div class="sys-error-text">${escapeHtml(entry.text)}</div><div class="sys-error-meta">${escapeHtml(entry.source || "TIM")} · ${new Date(entry.at).toLocaleTimeString()}</div></div>`).join("");
        sysErrorsEl.innerHTML = `${blocks}<div class="sys-error-actions"><button type="button" data-sys-action="showRows">查看并修正全部行</button><button type="button" data-sys-action="dismiss">忽略</button></div>`;
      }

      function extractErrorText(body) {
        const text = String(body || "").slice(0, 4000);
        try {
          const data = JSON.parse(text);
          const found = [];
          const walk = (value, depth) => {
            if (depth > 4 || value == null) return;
            if (typeof value === "string") {
              const clean = value.replace(/\s+/g, " ").trim();
              if (clean.length >= 2 && clean.length <= 300 && /[\u4e00-\u9fa5A-Za-z]/.test(clean)) found.push(clean);
              return;
            }
            if (Array.isArray(value)) { value.forEach((item) => walk(item, depth + 1)); return; }
            if (typeof value === "object") {
              ["msg", "message", "errorMsg", "errorMessage", "error", "errors", "detail", "data", "result"].forEach((key) => {
                if (value[key] !== undefined) walk(value[key], depth + 1);
              });
            }
          };
          walk(data, 0);
          const unique = [...new Set(found)].slice(0, 4);
          if (unique.length) return unique.join("；");
        } catch {}
        return text.slice(0, 300);
      }

      function looksLikeTimesheetError(text) {
        return /不允许|不能|无法|失败|无效|必填|为空|不匹配|请选择|请修正|TRDA|invalid|not allowed|denied|forbidden/i.test(String(text || ""));
      }

      function noteSystemError(text, source) {
        const clean = String(text || "").replace(/\s+/g, " ").trim().slice(0, 500);
        if (!clean) return;
        if (state.systemErrors.some((entry) => entry.text === clean)) return;
        state.systemErrors.push({ text: clean, source: source || "TIM", at: Date.now() });
        if (state.systemErrors.length > 6) state.systemErrors.splice(0, state.systemErrors.length - 6);
        renderSystemErrors();
        setStatus("TIM 返回报错，已抓到；点上方“查看并修正全部行”直接在面板里改，不用回 Excel。", "error");
        try {
          const tokens = systemErrorTokens();
          const rows = pageRows().filter((row) => !isBlankRow(row));
          const hit = tokens.length && rows.some((row) => rowHitTokens(row, tokens));
          if (viewMode === "rows") renderRowsView();
          else if (hit) setView("rows");
        } catch {}
      }

      function installSystemErrorHooks() {
        if (errorHookOriginals) return;
        const originals = { xhrOpen: XMLHttpRequest.prototype.open, xhrSend: XMLHttpRequest.prototype.send, fetch: window.fetch, fetchWrapped: null };
        errorHookOriginals = originals;
        const watchUrl = (url) => /timesheet|eng\/|ts\//i.test(String(url || ""));
        const isErrorResponse = (status, body) => {
          if (status >= 400) return true;
          const text = String(body || "");
          if (!text) return false;
          if (looksLikeTimesheetError(text)) return true;
          try {
            const data = JSON.parse(text);
            if (!data || typeof data !== "object") return false;
            if (data.success === false || data.ok === false) return true;
            const code = data.code !== undefined ? data.code : (data.status !== undefined ? data.status : data.errCode);
            if (code !== undefined && code !== null && !["0", "200", "0000", "success", "ok"].includes(String(code).toLowerCase())) return true;
          } catch {}
          return false;
        };
        try {
          XMLHttpRequest.prototype.open = function (method, url, ...rest) {
            try {
              this.__bomUrl = String(url || "");
              this.__bomMethod = String(method || "").toUpperCase();
            } catch {}
            return originals.xhrOpen.call(this, method, url, ...rest);
          };
          XMLHttpRequest.prototype.send = function (...args) {
            try {
              const method = String(this.__bomMethod || "").toUpperCase();
              if (watchUrl(this.__bomUrl) && (method === "POST" || method === "PUT" || method === "PATCH")) {
                this.addEventListener("loadend", () => {
                  try {
                    const body = String(this.responseText || "");
                    if (body && isErrorResponse(this.status, body)) noteSystemError(extractErrorText(body), `TIM 接口 ${this.status}`);
                  } catch {}
                });
              }
            } catch {}
            return originals.xhrSend.apply(this, args);
          };
        } catch {}
        try {
          if (originals.fetch) {
            const wrapped = function (input, init) {
              const url = typeof input === "string" ? input : (input && input.url) || "";
              const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
              const result = originals.fetch.apply(this, arguments);
              try {
                if (watchUrl(url) && (method === "POST" || method === "PUT" || method === "PATCH")) {
                  result.then((response) => {
                    response.clone().text().then((body) => {
                      if (isErrorResponse(response.status, body)) noteSystemError(extractErrorText(body), `TIM 接口 ${response.status}`);
                    }).catch(() => {});
                  }).catch(() => {});
                }
              } catch {}
              return result;
            };
            wrapped.__bomWrapped = true;
            originals.fetchWrapped = wrapped;
            window.fetch = wrapped;
          }
        } catch {}
        try {
          const observer = new MutationObserver((mutations) => {
            mutations.forEach((mutation) => {
              mutation.addedNodes.forEach((node) => {
                if (!(node instanceof HTMLElement)) return;
                if (node.id === "bom-smart-fill-panel" || node.closest?.("#bom-smart-fill-panel")) return;
                const text = (node.innerText || node.textContent || "").replace(/\s+/g, " ").trim();
                if (!text || text.length > 400) return;
                if (!looksLikeTimesheetError(text)) return;
                if (node.matches?.(".el-message, .el-message-box, .el-notification, .el-dialog, .el-dialog__wrapper")) noteSystemError(text, "TIM 弹窗");
              });
            });
          });
          observer.observe(document.body, { childList: true, subtree: true });
          state.systemErrorObserver = observer;
        } catch {}
      }

      function uninstallSystemErrorHooks() {
        if (!errorHookOriginals) return;
        const originals = errorHookOriginals;
        errorHookOriginals = null;
        try {
          XMLHttpRequest.prototype.open = originals.xhrOpen;
          XMLHttpRequest.prototype.send = originals.xhrSend;
        } catch {}
        try {
          if (originals.fetchWrapped && window.fetch === originals.fetchWrapped) window.fetch = originals.fetch;
        } catch {}
        try { state.systemErrorObserver?.disconnect(); } catch {}
        state.systemErrorObserver = null;
      }

      function selectOptionsHtml(list, current) {
        const currentText = String(current == null ? "" : current);
        const has = list.some((item) => String(item.value) === currentText);
        const fallback = has ? "" : `<option value="${escapeHtml(currentText)}" selected>${escapeHtml(currentText || "(空)")}（当前值）</option>`;
        return fallback + list.map((item) => `<option value="${escapeHtml(String(item.value))}" ${String(item.value) === currentText ? "selected" : ""}>${escapeHtml(item.label)}</option>`).join("");
      }

      function rowCardHtml(row, index, labels, labelMap, tokens) {
        const deleted = rowDeletes.has(row);
        const typeVal = String(rowVal(row, "type") || "").trim();
        const engList = engsForType(state.myEng, typeVal).map((hit) => ({ value: hit.code, label: `${hit.code} — ${hit.name || ""}`.trim() }));
        const lookup = state.cache.lookups.get(`${typeVal}:${String(rowVal(row, "engCode") || "").trim()}`);
        const activities = Array.isArray(lookup && lookup.engActivities) ? lookup.engActivities : [];
        const actList = activities.map((act) => {
          const code = String(act.code || act.name || "").trim();
          return code ? { value: code, label: act.description ? `${code} — ${String(act.description).slice(0, 30)}` : code } : null;
        }).filter(Boolean);
        const ttList = currentTimeTypes().map((tt) => ({ value: tt.value, label: `${tt.value} — ${tt.label}` }));
        const typeList = ["P", "C", "N"].map((type) => ({ value: type, label: TYPE_LABELS[type] || type }));
        const total = rowTotalHours(row);
        const patch = rowEdits.get(row);
        const changed = Boolean(patch && Object.keys(patch).length) && !deleted;
        const err = tokens.length > 0 && rowHitTokens(row, tokens);
        const dayInputs = dayFields.map((day) => {
          const inputId = `bom-row-${index}-${day}`;
          const value = rowVal(row, day);
          return `<label for="${inputId}">${escapeHtml(labelMap[day] || day.slice(0, 3))}<input id="${inputId}" type="number" step="0.5" min="0" max="24" value="${escapeHtml(String(value == null ? "" : value))}" data-row-field="${day}" data-row-index="${index}"></label>`;
        }).join("");
        return `<div class="ts-row ${err ? "row-error" : ""} ${deleted ? "row-deleted" : ""}">
          <div class="ts-row-head">
            <span class="ts-row-total ${total < 0.05 ? "zero" : ""}">${total ? total.toFixed(1) + "h" : "0h"}</span>
            <span class="ts-row-state ${err ? "err" : ""}">${err ? "TIM 报错可能在这一行" : changed ? "已修改，未应用" : ""}</span>
            <button type="button" data-row-action="delete" data-row-index="${index}">${deleted ? "撤销删除" : "删除此行"}</button>
          </div>
          <div class="ts-grid">
            <label>Type<select data-row-field="type" data-row-index="${index}">${selectOptionsHtml(typeList, typeVal)}</select></label>
            <label>Time Type<select data-row-field="timeType" data-row-index="${index}">${selectOptionsHtml(ttList, rowVal(row, "timeType"))}</select></label>
            <label>Engagement<select data-row-field="engCode" data-row-index="${index}">${selectOptionsHtml(engList, rowVal(row, "engCode"))}</select></label>
            <label>Activity<select data-row-field="activity" data-row-index="${index}">${selectOptionsHtml(actList, rowVal(row, "activity"))}</select></label>
            <label class="wide">Description<input type="text" value="${escapeHtml(String(rowVal(row, "description") || ""))}" data-row-field="description" data-row-index="${index}" spellcheck="false"></label>
          </div>
          <div class="ts-days">${dayInputs}</div>
        </div>`;
      }

      function renderRowsView() {
        const table = pageRows();
        const tokens = systemErrorTokens();
        const labels = currentWeekLabels();
        const labelMap = Object.fromEntries(labels.map((entry) => [entry.day, entry.label]));
        const items = table.map((row, index) => ({ row, index })).filter(({ row }) => !isBlankRow(row));
        renderSystemErrors();
        if (!items.length) {
          preview.innerHTML = '<div class="empty">本周页面上还没有行。先粘贴 Excel 填入，或点「沿用上周」。</div>';
          return;
        }
        const editCount = [...rowEdits.keys()].filter((row) => table.includes(row) && !rowDeletes.has(row) && rowEdits.get(row) && Object.keys(rowEdits.get(row)).length).length;
        const deleteCount = [...rowDeletes].filter((row) => table.includes(row)).length;
        const head = `<div class="rows-head"><b>本周全部行</b><span>${items.length} 行 · 改完点下方“应用修改到页面”</span></div>`;
        const list = items.map(({ row, index }) => rowCardHtml(row, index, labels, labelMap, tokens)).join("");
        preview.innerHTML = `${head}<div class="table-scroll"><div class="rows-list">${list}</div></div><div class="rows-actions"><button type="button" data-row-action="apply" ${(editCount + deleteCount) ? "" : "disabled"}>应用修改到页面${(editCount + deleteCount) ? `（${editCount + deleteCount} 行）` : ""}</button><button type="button" data-row-action="discard" ${(editCount + deleteCount) ? "" : "disabled"}>放弃修改</button></div>`;
        ensureRowsDictionaries(items);
      }

      async function ensureRowsDictionaries(items) {
        if (viewMode !== "rows") return;
        let needRender = false;
        if (!state.myEng.byCode.size && Date.now() - rowLookupState.lastEngLoad > 5000) {
          rowLookupState.lastEngLoad = Date.now();
          try {
            await loadMyEngLists(false);
            needRender = state.myEng.byCode.size > 0;
          } catch {}
        }
        const jobs = [];
        items.forEach(({ row }) => {
          if (rowDeletes.has(row)) return;
          const type = String(rowVal(row, "type") || "").trim();
          const eng = String(rowVal(row, "engCode") || "").trim();
          if (!type || !eng) return;
          const key = `${type}:${eng}`;
          if (state.cache.lookups.has(key) || rowLookupState.loading.has(key) || rowLookupState.failed.has(key)) return;
          rowLookupState.loading.add(key);
          jobs.push(getLookup(type, eng).then(() => {
            needRender = true;
          }).catch(() => {
            rowLookupState.failed.add(key);
          }).finally(() => {
            rowLookupState.loading.delete(key);
          }));
        });
        if (jobs.length) await Promise.all(jobs);
        if (needRender && viewMode === "rows") renderRowsView();
      }

      function refreshRowActions() {
        const table = pageRows();
        const editCount = [...rowEdits.keys()].filter((row) => table.includes(row) && !rowDeletes.has(row) && rowEdits.get(row) && Object.keys(rowEdits.get(row)).length).length;
        const deleteCount = [...rowDeletes].filter((row) => table.includes(row)).length;
        const count = editCount + deleteCount;
        preview.querySelectorAll('[data-row-action="apply"]').forEach((btn) => {
          btn.disabled = !count;
          btn.textContent = count ? `应用修改到页面（${count} 行）` : "应用修改到页面";
        });
        preview.querySelectorAll('[data-row-action="discard"]').forEach((btn) => {
          btn.disabled = !count;
        });
      }

      function applyRowEdits() {
        const vm = findTimesheetVm();
        const table = Array.isArray(vm.$data.tableData) ? vm.$data.tableData : null;
        if (!table) throw new Error("TIM 表格未就绪");
        const editedRows = [...rowEdits.entries()].filter(([row, patch]) => table.includes(row) && !rowDeletes.has(row) && patch && Object.keys(patch).length);
        const deletedRows = [...rowDeletes].filter((row) => table.includes(row));
        if (!editedRows.length && !deletedRows.length) return { changed: 0, deleted: 0, rows: 0 };
        rememberWeekSnapshot(table);
        pushUndoSnapshot(table);
        let changed = 0;
        editedRows.forEach(([row, patch]) => {
          ["timeType", "type", "engCode", "activity", "description"].forEach((field) => {
            if (!Object.prototype.hasOwnProperty.call(patch, field)) return;
            const value = String(patch[field] == null ? "" : patch[field]).trim();
            if (String(row[field] == null ? "" : row[field]).trim() === value) return;
            if (vm.$set) vm.$set(row, field, value);
            else row[field] = value;
            changed += 1;
          });
          dayFields.forEach((day) => {
            if (!Object.prototype.hasOwnProperty.call(patch, day)) return;
            const raw = String(patch[day] == null ? "" : patch[day]).trim();
            const num = raw ? Math.min(24, Math.max(0, parseNumber(raw))) : 0;
            const next = num ? num.toFixed(1) : "";
            if (String(row[day] == null ? "" : row[day]).trim() === next) return;
            if (vm.$set) vm.$set(row, day, next);
            else row[day] = next;
            changed += 1;
          });
        });
        let deleted = 0;
        if (deletedRows.length) {
          const keep = table.filter((row) => !rowDeletes.has(row));
          if (vm.$set) vm.$set(vm.$data, "tableData", keep);
          else vm.$data.tableData = keep;
          keep.forEach((row, index) => {
            if (vm.$set) vm.$set(row, "$index", index);
            else row.$index = index;
          });
          deleted = deletedRows.length;
          if (!keep.some(isBlankRow)) {
            try { vm.addRow?.(); } catch {}
          }
        }
        rowEdits.clear();
        rowDeletes.clear();
        refreshSummary();
        return { changed, deleted, rows: editedRows.length };
      }

      function simulateSystemError(text) {
        noteSystemError(text || "测试：字段不允许写入", "手动模拟");
      }

      viewSwitch.addEventListener("click", (event) => {
        const btn = event.target.closest(".view-btn");
        if (!btn || !viewSwitch.contains(btn)) return;
        if (btn.dataset.view === viewMode) return;
        setView(btn.dataset.view);
      });

      sysErrorsEl.addEventListener("click", (event) => {
        const btn = event.target.closest("[data-sys-action]");
        if (!btn) return;
        if (btn.dataset.sysAction === "showRows") {
          setView("rows");
          return;
        }
        if (btn.dataset.sysAction === "dismiss") {
          state.systemErrors.length = 0;
          renderSystemErrors();
          setStatus("已忽略 TIM 报错提示。", "");
        }
      });

      preview.addEventListener("change", (event) => {
        if (viewMode !== "rows") return;
        const control = event.target.closest("[data-row-field]");
        if (!control || !preview.contains(control)) return;
        const field = control.dataset.rowField;
        if (!["type", "timeType", "engCode", "activity"].includes(field)) return;
        const row = pageRows()[Number(control.dataset.rowIndex)];
        if (!row) return;
        const patch = rowEdits.get(row) || {};
        patch[field] = control.value;
        if (field === "type" || field === "engCode") delete patch.activity;
        rowEdits.set(row, patch);
        renderRowsView();
      });

      preview.addEventListener("input", (event) => {
        if (viewMode !== "rows") return;
        const control = event.target.closest("[data-row-field]");
        if (!control || !preview.contains(control)) return;
        const field = control.dataset.rowField;
        if (field !== "description" && !dayFields.includes(field)) return;
        const row = pageRows()[Number(control.dataset.rowIndex)];
        if (!row) return;
        const patch = rowEdits.get(row) || {};
        patch[field] = control.value;
        rowEdits.set(row, patch);
        refreshRowActions();
      });

      preview.addEventListener("click", (event) => {
        if (viewMode !== "rows") return;
        const btn = event.target.closest("[data-row-action]");
        if (!btn || !preview.contains(btn)) return;
        const action = btn.dataset.rowAction;
        if (action === "delete") {
          const row = pageRows()[Number(btn.dataset.rowIndex)];
          if (!row) return;
          if (rowDeletes.has(row)) rowDeletes.delete(row);
          else rowDeletes.add(row);
          renderRowsView();
          return;
        }
        if (action === "discard") {
          rowEdits.clear();
          rowDeletes.clear();
          renderRowsView();
          setStatus("已放弃面板里的未应用修改。", "");
          return;
        }
        if (action === "apply") {
          try {
            const result = applyRowEdits();
            if (!result.changed && !result.deleted) {
              setStatus("没有实际改动。", "warn");
              return;
            }
            const zeroRows = pageRows().filter((row) => !isBlankRow(row) && dayFields.every((day) => !parseNumber(row[day]))).length;
            setStatus(`已把 ${result.rows} 行修改${result.deleted ? `、删除 ${result.deleted} 行` : ""}应用到页面（未保存）。${zeroRows ? `注意：还有 ${zeroRows} 行是 0 小时，保存会被 TIM 拒绝。` : ""}`, zeroRows ? "warn" : "ok");
            renderRowsView();
          } catch (err) {
            setStatus(err && err.message ? err.message : String(err), "error");
          }
        }
      });

      installSystemErrorHooks();

      const menuOutsideHandler = (event) => {
        if (moreMenu.hidden) return;
        if (moreMenu.contains(event.target) || moreBtn.contains(event.target)) return;
        moreMenu.hidden = true;
      };
      moreBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        moreMenu.hidden = !moreMenu.hidden;
      });
      moreMenu.addEventListener("click", (event) => {
        const item = event.target.closest("[data-menu-action]");
        if (!item) return;
        moreMenu.hidden = true;
        const target = toolsBar.querySelector(`button[data-action="${item.dataset.menuAction}"]`);
        if (target) {
          target.click();
          return;
        }
        run(item.dataset.menuAction);
      });
      document.addEventListener("pointerdown", menuOutsideHandler, true);

      const historyBox = document.createElement("div");
      historyBox.className = "eng-batch history-box";
      historyBox.innerHTML = `
        <div class="eng-batch-head"><strong>批量修改工时</strong><span>改描述规则 + 历史周排队：一键逐周填入，你在 TIM 保存后自动去下一周</span></div>
        <div class="autorun-bar">
          <button class="wizard-primary" type="button" data-autorun="start">一键开始处理</button>
        </div>
        <div class="autorun-note" data-role="autorunNote">一键逐周跳转并自动填入修改；你在 TIM 点「保存」后会自动去下一周。只改页面，不保存、不提交。</div>
        <div class="queue" data-role="queue"></div>
        <div class="history-pick">
          <select data-role="weekPick" aria-label="选择历史周"><option value="">周列表读取中…</option></select>
          <button class="secondary-btn" type="button" data-action="histJump">跳到这一周</button>
        </div>
        <div class="eng-batch-actions">
          <button class="secondary-btn" type="button" data-action="histHome">回到本周</button>
        </div>
        <div class="history-week" data-role="historyWeek">当前页：读取中…</div>
        <div class="history-tip">核对只读 TIM，不会改任何东西；应用只改浏览器里的表格，从不保存、不提交。已处理（Processed）的周如果 TIM 不允许保存，需要先在 TIM 撤销/重开这一周再改。</div>
        <div class="eng-batch-status" data-role="historyState"></div>`;
      engBatchBox.after(historyBox);
      const historyWeekEl = historyBox.querySelector('[data-role="historyWeek"]');
      const historyStateEl = historyBox.querySelector('[data-role="historyState"]');
      const weekPickEl = historyBox.querySelector('[data-role="weekPick"]');
      let historyTimer = null;
      let weekPickSig = "";
      function cleanWeekLabel(text) {
        return String(text || "")
          .replace(/(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})\s+(\d{4})/, (m, mon, day, year) => `${String(day).padStart(2, "0")} ${mon.slice(0, 3)} ${year}`)
          .replace(/\(/g, " (")
          .replace(/\s+/g, " ")
          .trim();
      }
      function weekIsoFromStr(text) {
        const monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
        const found = String(text || "").match(/(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})\s+(\d{4})/);
        if (!found) return "";
        const month = monthNames.indexOf(found[1]) + 1;
        return `${found[3]}-${pad2(month)}-${pad2(found[2])}`;
      }
      function historyWeeks() {
        try {
          const vm = findTimesheetVm();
          const list = Array.isArray(vm.$data.weekPage?.total) ? vm.$data.weekPage.total : [];
          return list.filter((w) => w && w.id != null).map((w) => ({
            id: String(w.id),
            label: cleanWeekLabel(w.weekEndStr) || String(w.id),
            weekEnd: weekIsoFromStr(w.weekEndStr),
            processed: /processed/i.test(String(w.weekEndStr || "")),
          }));
        } catch (err) {
          return [];
        }
      }
      function fillWeekPick() {
        const weeks = historyWeeks();
        const vm = findTimesheetVm();
        const currentId = vm ? String(vm.$data.timesheetId || "") : "";
        const sig = `${weeks.length}|${weeks[0]?.id || ""}|${weeks[weeks.length - 1]?.id || ""}|${currentId}`;
        if (sig === weekPickSig) return;
        weekPickSig = sig;
        if (!weeks.length) {
          weekPickEl.innerHTML = '<option value="">没有读到历史周列表</option>';
          return;
        }
        weekPickEl.innerHTML = weeks.map((w) => `<option value="${escapeHtml(w.id)}">${escapeHtml(w.label)}</option>`).join("");
        if (currentId && weeks.some((w) => w.id === currentId)) weekPickEl.value = currentId;
      }
      const queueEl = historyBox.querySelector('[data-role="queue"]');
      const QUEUE_KEY = "bomCopilot.v1.1.queue";
      const DAY_SHORT = { saturday: "Sat", sunday: "Sun", monday: "Mon", tuesday: "Tue", wednesday: "Wed", thursday: "Thu", friday: "Fri" };
      const clipText = (text, max = 24) => {
        const raw = String(text == null ? "" : text);
        return raw.length > max ? `${raw.slice(0, max)}…` : raw;
      };
      let queueState = { sig: "", states: {}, pre: {}, focus: "" };
      let queueHtmlSig = "";
      let queueBusy = false;
      let verifyTimer = null;
      let verifyWeekEnd = "";
      let verifyEndsAt = 0;
      let verifyBusy = false;
      const AUTORUN_KEY = "bomCopilot.v1.1.autorun";
      let autorun = { sig: "", active: false, focus: "" };
      let autorunBusy = false;
      let autorunJumpAt = 0;
      let autorunRetry = { at: 0, n: 0 };
      let autorunTimer = null;
      function planWeekSig(week) {
        const desc = week.items.map((item) => `${item.descriptionFrom || ""}\u0001${item.description || ""}`).join("\u0002");
        return `${week.weekEnd}:${week.total}:${week.items.length}:${desc.length}:${desc}`;
      }
      function planQueueSig() {
        return currentPlan && currentPlan.mode === "target" ? currentPlan.weeks.map(planWeekSig).join(",") : "";
      }
      function saveQueueState() {
        try {
          if (queueState.sig) sessionStorage.setItem(QUEUE_KEY, JSON.stringify(queueState));
          else sessionStorage.removeItem(QUEUE_KEY);
        } catch {}
      }
      function ensureQueueState() {
        const sig = planQueueSig();
        if (!sig) {
          if (queueState.sig) {
            stopWeekVerify();
            queueState = { sig: "", states: {}, pre: {}, focus: "" };
            saveQueueState();
          }
          return false;
        }
        if (queueState.sig === sig) return true;
        stopWeekVerify();
        queueState = { sig, states: {}, pre: {}, focus: "" };
        try {
          const raw = JSON.parse(sessionStorage.getItem(QUEUE_KEY) || "null");
          if (raw && raw.sig === sig) queueState = { sig, states: raw.states || {}, pre: raw.pre || {}, focus: String(raw.focus || "") };
        } catch {}
        saveQueueState();
        return true;
      }
      function currentFocusWeek() {
        const weeks = currentPlan.weeks;
        if (queueState.focus && weeks.some((week) => week.weekEnd === queueState.focus)) return queueState.focus;
        const todo = weeks.find((week) => queueState.states[week.weekEnd] !== "saved");
        return (todo || weeks[0]).weekEnd;
      }
      function nextTodoWeek(afterWeekEnd) {
        const weeks = currentPlan.weeks;
        const index = Math.max(weeks.findIndex((week) => week.weekEnd === afterWeekEnd), 0);
        for (let i = index + 1; i < weeks.length; i += 1) {
          if (queueState.states[weeks[i].weekEnd] !== "saved") return weeks[i].weekEnd;
        }
        for (let i = 0; i < index; i += 1) {
          if (queueState.states[weeks[i].weekEnd] !== "saved") return weeks[i].weekEnd;
        }
        return "";
      }
      function loadAutorun() {
        try {
          const raw = JSON.parse(sessionStorage.getItem(AUTORUN_KEY) || "null");
          if (raw && raw.active) autorun = { sig: String(raw.sig || ""), active: true, focus: String(raw.focus || "") };
        } catch {}
      }
      function saveAutorun() {
        try {
          if (autorun.active) sessionStorage.setItem(AUTORUN_KEY, JSON.stringify(autorun));
          else sessionStorage.removeItem(AUTORUN_KEY);
        } catch {}
      }
      function setTwoCol(on) {
        const next = Boolean(on) || autorun.active;
        const was = root.classList.contains("two-col");
        root.classList.toggle("two-col", next);
        if (next && historyBox.parentElement !== colB) colB.insertBefore(historyBox, colB.firstChild);
        else if (!next && historyBox.parentElement !== colA) colA.insertBefore(historyBox, weekBar);
        if (next && !was) {
          const rect = clampPanelRect(currentPanelRect());
          const target = Math.min(Math.max(rect.width, 900), window.innerWidth - 16);
          if (target > rect.width + 30) {
            applyPanelRect({
              left: Math.max(8, Math.min(rect.left, window.innerWidth - target - 8)),
              top: rect.top,
              width: target,
              height: rect.height,
            });
            storePanelRect();
          }
        }
      }
      function renderAutorun() {
        const btn = historyBox.querySelector("[data-autorun]");
        if (btn) {
          const active = autorun.active;
          btn.textContent = active ? "停止自动处理" : "一键开始处理";
          btn.dataset.autorun = active ? "stop" : "start";
          btn.classList.toggle("stopping", active);
        }
        const note = historyBox.querySelector('[data-role="autorunNote"]');
        if (note) {
          if (autorun.active && currentPlan && currentPlan.weeks) {
            const total = currentPlan.weeks.length;
            const done = currentPlan.weeks.filter((week) => queueState.states[week.weekEnd] === "saved").length;
            note.textContent = `自动处理中：${done}/${total} 周已保存 · 当前 ${weekLabel(autorun.focus)} · 在 TIM 保存后自动继续`;
            note.className = "autorun-note active";
          } else {
            note.textContent = "一键逐周跳转并自动填入修改；你在 TIM 点「保存」后会自动去下一周。只改页面，不保存、不提交。";
            note.className = "autorun-note";
          }
        }
        setTwoCol(historyBox.classList.contains("open"));
      }
      function flashFocusWeek(weekEnd) {
        try {
          const week = currentPlan && currentPlan.weeks.find((item) => item.weekEnd === weekEnd);
          const vm = findTimesheetVm();
          if (!week || !vm) return;
          const keys = new Set(week.items.map((item) => `${String(item.engCode || "").trim()}|${String(item.activity || "").trim()}`));
          const rows = (vm.$data.tableData || []).filter((row) => row && keys.has(`${String(row.engCode || "").trim()}|${String(row.activity || "").trim()}`));
          flashTimRows(rows);
        } catch {}
      }
      function stopAutorun(message, kind = "") {
        autorun.active = false;
        autorun.sig = "";
        autorun.focus = "";
        saveAutorun();
        stopWeekVerify();
        renderQueue();
        renderAutorun();
        setHistoryState(message || "自动处理已停止。", kind);
        setStatus(message || "自动处理已停止。", kind);
      }
      function finishAutorun() {
        const total = currentPlan ? currentPlan.weeks.length : 0;
        autorun.active = false;
        autorun.sig = "";
        autorun.focus = "";
        saveAutorun();
        stopWeekVerify();
        renderQueue();
        renderAutorun();
        setHistoryState(`自动处理完成：${total} 周都已在 TIM 生效 ✓。请在 TIM 里确认总工时并提交。`, "ok");
        setStatus(`批量修改完成：${total} 周都已保存 ✓`, "ok");
        showPageToast(`全部 ${total} 周都已保存 ✓ 请在 TIM 里确认并提交`);
      }
      function autoAdvance(fromWeek) {
        if (!autorun.active) return;
        if (fromWeek && autorun.focus !== fromWeek) return;
        const next = nextTodoWeek(fromWeek);
        if (!next) {
          finishAutorun();
          return;
        }
        autorun.focus = next;
        autorunJumpAt = Date.now();
        autorunRetry = { at: Date.now(), n: 0 };
        if (queueState.sig) queueState.focus = next;
        saveQueueState();
        saveAutorun();
        renderQueue();
        renderAutorun();
        const hit = historyWeeks().find((week) => week.weekEnd === next);
        if (!hit) {
          stopAutorun(`TIM 周列表里没有 ${weekLabel(next)}，自动处理已停止。`, "warn");
          return;
        }
        setHistoryState(`${weekLabel(fromWeek)} 已保存 ✓，自动前往 ${weekLabel(next)}…`, "ok");
        setStatus(`${weekLabel(fromWeek)} 已保存 ✓ 正在打开 ${weekLabel(next)}…`, "ok");
        showPageToast(`${weekLabel(fromWeek)} 已保存 ✓ 正在打开 ${weekLabel(next)}`);
        setTimeout(() => jumpToWeek(hit.id), 800);
      }
      function autorunStep() {
        if (!autorun.active || autorunBusy) return;
        if (!currentPlan || currentPlan.mode !== "target" || !currentPlan.weeks || !currentPlan.weeks.length) return;
        if (!ensureQueueState()) return;
        const sig = planQueueSig();
        if (autorun.sig && sig && autorun.sig !== sig) {
          stopAutorun("宽表数据或描述规则变了，自动处理已停止。重新点「一键开始处理」即可继续。", "warn");
          return;
        }
        if (sig) autorun.sig = sig;
        if (!hasTimesheetVm()) return;
        let focus = autorun.focus;
        if (!currentPlan.weeks.some((week) => week.weekEnd === focus)) focus = currentFocusWeek();
        autorun.focus = focus;
        queueState.focus = focus;
        saveAutorun();
        const page = pageWeekInfo();
        const state = queueState.states[focus] || "pending";
        if (state === "saved") {
          autoAdvance(focus);
          return;
        }
        if (page.weekEnd !== focus) {
          const hit = historyWeeks().find((week) => week.weekEnd === focus);
          if (!hit) {
            if (!autorunJumpAt) autorunJumpAt = Date.now();
            if (Date.now() - autorunJumpAt < 20000) {
              setHistoryState(`自动处理：TIM 周列表还没读出来，稍后继续 ${weekLabel(focus)}…`, "");
              return;
            }
            stopAutorun(`TIM 周列表里没有 ${weekLabel(focus)}，自动处理已停止。`, "warn");
            return;
          }
          if (Date.now() - autorunJumpAt > 5000) {
            autorunJumpAt = Date.now();
            autorunRetry = { at: Date.now(), n: 0 };
            saveAutorun();
            setHistoryState(`自动处理：正在前往 ${weekLabel(focus)}…`, "");
            setStatus(`自动处理：正在打开 ${weekLabel(focus)}…`, "");
            jumpToWeek(hit.id);
          }
          return;
        }
        if (state === "applied") {
          startWeekVerify(focus);
          setHistoryState(`${weekLabel(focus)} 已填入，等你在 TIM 点「保存」；检测到保存后自动去下一周。`, "");
          return;
        }
        autoApplyFocus();
      }
      async function autoApplyFocus() {
        if (autorunBusy || !autorun.active) return;
        const focus = autorun.focus;
        autorunBusy = true;
        try {
          setHistoryState(`自动处理：正在把 ${weekLabel(focus)} 的修改自动填入页面…`, "");
          setStatus(`自动处理：正在填入 ${weekLabel(focus)}…`, "");
          await run("fill");
          if (pendingApplySignature) {
            setStatus(`自动处理：${weekLabel(focus)} 变动较大，自动确认后填入…`, "");
            await run("fill");
          }
          await sleep(600);
          const state = queueState.states[focus];
          if (state === "applied") {
            autorunRetry = { at: 0, n: 0 };
            flashFocusWeek(focus);
            showPageToast(`${weekLabel(focus)} 已自动填入，请在 TIM 里点「保存」`);
            setHistoryState(`${weekLabel(focus)} 已填入。请在 TIM 点「保存」，我会自动检测并继续下一周。`, "");
            startWeekVerify(focus);
            return;
          }
          if (state === "saved") {
            autoAdvance(focus);
            return;
          }
          if (Date.now() - autorunRetry.at < 45000 && autorunRetry.n < 6) {
            autorunRetry.n += 1;
            setHistoryState(`自动处理：TIM 页面还在加载 ${weekLabel(focus)}，稍后自动重试…`, "");
            setStatus(`自动处理：TIM 表格还没加载完，${weekLabel(focus)} 稍后自动重试…`, "");
            return;
          }
          const ok = await verifyWeek(focus, {});
          if (!ok) {
            stopAutorun(`自动填入没有生效（${weekLabel(focus)}）。请查看面板提示，处理好后重新点「一键开始处理」。`, "warn");
            return;
          }
          autoAdvance(focus);
        } finally {
          autorunBusy = false;
        }
      }
      function startAutorun() {
        const st = String(textarea.value || "").trim();
        if (!currentPlan && st) updatePlanFromText(st);
        if (!currentPlan || currentPlan.mode !== "target" || !currentPlan.weeks || !currentPlan.weeks.length) {
          setHistoryState("先粘贴修订宽表（至少含 EngCode、TransactionDate、ChargeHours），再点「一键开始处理」。", "warn");
          return;
        }
        if (!hasTimesheetVm()) {
          setHistoryState("TIM 表格还没加载完，等页面里出现工时表后再试。", "warn");
          return;
        }
        if (!ensureQueueState()) return;
        autorun.active = true;
        autorunRetry = { at: Date.now(), n: 0 };
        autorun.sig = planQueueSig();
        autorun.focus = currentFocusWeek();
        queueState.focus = autorun.focus;
        saveQueueState();
        saveAutorun();
        historyBox.classList.add("open");
        ensureHistoryTimer();
        ensureAutorunTimer();
        refreshHistoryWeek();
        renderAutorun();
        setHistoryState(`自动处理开始：共 ${currentPlan.weeks.length} 周，先处理 ${weekLabel(autorun.focus)}。`, "");
        autorunStep();
      }
      function ensureAutorunTimer() {
        if (autorunTimer) return;
        autorunTimer = setInterval(() => {
          if (!autorun.active) {
            clearInterval(autorunTimer);
            autorunTimer = null;
            return;
          }
          if (historyBox.classList.contains("open")) refreshHistoryWeek();
          autorunStep();
        }, 2500);
      }
      function stopWeekVerify() {
        if (verifyTimer) {
          clearInterval(verifyTimer);
          verifyTimer = null;
        }
        verifyWeekEnd = "";
        verifyEndsAt = 0;
      }
      function startWeekVerify(weekEnd) {
        if (!weekEnd || !currentPlan || currentPlan.mode !== "target") return;
        if (!ensureQueueState()) return;
        if (queueState.states[weekEnd] === "saved") return;
        if (verifyTimer && verifyWeekEnd === weekEnd) return;
        stopWeekVerify();
        verifyWeekEnd = weekEnd;
        verifyEndsAt = Date.now() + 5 * 60 * 1000;
        verifyWeek(weekEnd, { silent: true });
        verifyTimer = setInterval(() => {
          if (!findTimesheetVm()) {
            stopWeekVerify();
            return;
          }
          if (Date.now() > verifyEndsAt) {
            stopWeekVerify();
            if (historyBox.classList.contains("open")) {
              setHistoryState(`${weekLabel(weekEnd)} 还没读到保存后的数据。在 TIM 点「保存」后回到这一周点「立即核对」，或手动标记已保存。`, "warn");
            }
            return;
          }
          verifyWeek(weekEnd, { silent: true });
        }, 6000);
      }
      async function verifyWeek(weekEnd, options = {}) {
        if (verifyBusy) return false;
        if (!ensureQueueState()) return false;
        if (queueState.states[weekEnd] === "saved") {
          stopWeekVerify();
          return true;
        }
        const week = currentPlan.weeks.find((item) => item.weekEnd === weekEnd);
        const hit = historyWeeks().find((item) => item.weekEnd === weekEnd);
        if (!week || !hit) return false;
        verifyBusy = true;
        if (options.manual) setHistoryState(`正在读回 ${weekLabel(weekEnd)} 的 TIM 数据核对…`, "");
        try {
          const rows = await fetchWeekRows(hit.id);
          const diff = await previewOrApplyPlan(currentPlan, week, { preflight: true, table: rows });
          const changeCount = Array.isArray(diff.changes) ? diff.changes.length : 0;
          const descCount = Array.isArray(diff.descChanges) ? diff.descChanges.length : 0;
          const conflictCount = Array.isArray(diff.descConflicts) ? diff.descConflicts.length : 0;
          const addedCount = Array.isArray(diff.newEntries) ? diff.newEntries.length : 0;
          const ambiguousCount = Array.isArray(diff.ambiguous) ? diff.ambiguous.length : 0;
          const shortCount = Array.isArray(diff.shortfalls) ? diff.shortfalls.length : 0;
          const consistent = !changeCount && !descCount && !addedCount && !ambiguousCount && !shortCount && !conflictCount && !diff.clearRows;
          if (consistent) {
            queueState.states[weekEnd] = "saved";
            saveQueueState();
            stopWeekVerify();
            renderQueue();
            setHistoryState(`${weekLabel(weekEnd)} 已在 TIM 生效 ✓`, "ok");
            if (autorun.active && autorun.focus === weekEnd) autoAdvance(weekEnd);
            return true;
          }
          if (options.manual) {
            const parts = [];
            if (changeCount) parts.push(`${changeCount} 处还没生效`);
            if (descCount) parts.push(`${descCount} 行描述还没生效`);
            if (addedCount) parts.push(`${addedCount} 行还没新增`);
            if (conflictCount) parts.push(`${conflictCount} 项描述有多个候选`);
            if (diff.clearRows) parts.push(`${diff.clearRows} 行还没清除`);
            setHistoryState(`TIM 里还没生效：${parts.join("、") || "仍有差异"}。在 TIM 点「保存」后再核对。`, "warn");
          }
        } catch (err) {
          if (options.manual) setHistoryState(`核对失败：${(err && err.message) || err}`, "warn");
        } finally {
          verifyBusy = false;
        }
        return false;
      }
      function markQueueApplied(weekEnd) {
        if (!weekEnd || !ensureQueueState()) return;
        if (queueState.states[weekEnd] === "saved") {
          stopWeekVerify();
          return;
        }
        queueState.states[weekEnd] = "applied";
        queueState.focus = weekEnd;
        saveQueueState();
        if (historyBox.classList.contains("open")) {
          renderQueue();
          setHistoryState(`${weekLabel(weekEnd)} 已填入表格（未保存）。去 TIM 点「保存」，我会自动读回核对。`, "");
        }
        startWeekVerify(weekEnd);
      }
      function wizardHint(state, isPage, hit, weekEnd) {
        if (!hit) return "TIM 周列表里没有这一周，既不能跳转，也不能自动核对。";
        if (state === "saved") {
          const next = nextTodoWeek(weekEnd);
          return next ? "已读回 TIM 确认生效。接下来处理下一周。" : "所有周都已在 TIM 生效。总工时和提交请在 TIM 里自行确认。";
        }
        if (state === "applied") {
          return isPage
            ? "已填入浏览器表格，但还没保存。现在去 TIM 点「保存」，我会每 6 秒读回核对，生效后自动打勾。"
            : "这一周已经填过、还没保存。跳回去后在 TIM 点「保存」，再点「立即核对」。";
        }
        return isPage
          ? "点「应用这一周」只改浏览器里的表格，不会保存。填完请在 TIM 点「保存」。"
          : "点上面的按钮跳到这一周，粘贴的修订宽表会保留，然后点「应用这一周」。";
      }
      function renderQueue() {
        renderAutorun();
        if (!ensureQueueState()) {
          if (queueHtmlSig !== "empty") {
            queueEl.innerHTML = '<div class="queue-empty">粘贴修订宽表后，这里会按周列出核对结果，并带你逐周应用、保存、核对。</div>';
            queueHtmlSig = "empty";
          }
          return;
        }
        const page = pageWeekInfo();
        const weeks = historyWeeks();
        const total = currentPlan.weeks.length;
        const done = currentPlan.weeks.filter((week) => queueState.states[week.weekEnd] === "saved").length;
        const focusWeekEnd = currentFocusWeek();
        const focusIndex = Math.max(currentPlan.weeks.findIndex((week) => week.weekEnd === focusWeekEnd), 0);
        const focusWeek = currentPlan.weeks[focusIndex];
        const focusHit = weeks.find((w) => w.weekEnd === focusWeek.weekEnd);
        const focusPre = queueState.pre[focusWeek.weekEnd];
        const focusState = queueState.states[focusWeek.weekEnd] || "pending";
        const isPage = page.weekEnd === focusWeek.weekEnd;
        const preText = focusPre ? focusPre.text : "核对中…";
        const preKind = focusPre ? focusPre.kind : "none";
        const chips = [
          focusHit && focusHit.processed ? '<span class="wizard-chip processed">Processed</span>' : "",
          focusState === "saved" ? '<span class="wizard-chip saved">已生效</span>' : focusState === "applied" ? '<span class="wizard-chip applied">待保存</span>' : "",
        ].join("");
        const detail = focusPre && Array.isArray(focusPre.detail) ? focusPre.detail : [];
        const detailLines = detail.map((item) => {
          if (item.kind === "desc") {
            const from = item.from == null || item.from === "" ? "空" : clipText(item.from);
            const to = item.to == null || item.to === "" ? "空" : clipText(item.to);
            return `<div class="wizard-line"><code>${escapeHtml(item.eng || "")}</code><span>${escapeHtml(item.act || "")}</span><b title="${escapeHtml(String(item.from == null ? "" : item.from) + " → " + String(item.to == null ? "" : item.to))}">描述 ${escapeHtml(from)} → ${escapeHtml(to)}</b></div>`;
          }
          const day = DAY_SHORT[item.day] || item.day;
          const from = Number(item.from || 0).toFixed(1);
          const to = Number(item.to || 0).toFixed(1);
          return `<div class="wizard-line"><code>${escapeHtml(item.eng || "")}</code><span>${escapeHtml(item.act || "")}</span><b>${escapeHtml(day)} ${from} → ${to}h</b></div>`;
        });
        const restCount = focusPre && focusPre.changeCount > detail.length ? focusPre.changeCount - detail.length : 0;
        if (restCount) detailLines.push(`<div class="wizard-line extra">…还有 ${restCount} 处修改</div>`);
        if (focusPre && focusPre.conflicts) detailLines.push(`<div class="wizard-line extra">${focusPre.conflicts} 项描述有多个候选（应用时跳过）</div>`);
        if (focusPre && focusPre.added) detailLines.push(`<div class="wizard-line extra">新增 ${focusPre.added} 行 · +${Number(focusPre.addedHours || 0).toFixed(1)}h</div>`);
        if (focusPre && focusPre.cleared) detailLines.push(`<div class="wizard-line extra">清 ${focusPre.cleared} 行（扣到 0）</div>`);
        const diffHtml = detailLines.length ? `<div class="wizard-diff">${detailLines.join("")}</div>` : "";
        let primary = "";
        let mark = "";
        if (focusState === "saved") {
          const next = nextTodoWeek(focusWeek.weekEnd);
          primary = next
            ? `<button class="wizard-primary" type="button" data-action="queueNext" data-weekend="${escapeHtml(focusWeek.weekEnd)}">下一周：${escapeHtml(weekLabel(next))}</button>`
            : `<button class="wizard-primary" type="button" disabled>${total} 周全部生效 ✓</button>`;
        } else if (!focusPre) {
          primary = '<button class="wizard-primary" type="button" disabled>核对中…</button>';
        } else if (focusState === "applied") {
          primary = isPage
            ? `<button class="wizard-primary" type="button" data-action="queueVerify" data-weekend="${escapeHtml(focusWeek.weekEnd)}">立即核对是否已保存</button>`
            : `<button class="wizard-primary" type="button" data-action="queueGo" data-weekend="${escapeHtml(focusWeek.weekEnd)}"${focusHit ? "" : " disabled"}>去这一周保存</button>`;
          mark = `<button class="wizard-mark" type="button" data-action="queueSaved" data-weekend="${escapeHtml(focusWeek.weekEnd)}">手动标记已保存</button>`;
        } else {
          primary = isPage
            ? `<button class="wizard-primary" type="button" data-action="queueApply" data-weekend="${escapeHtml(focusWeek.weekEnd)}">应用这一周</button>`
            : `<button class="wizard-primary" type="button" data-action="queueGo" data-weekend="${escapeHtml(focusWeek.weekEnd)}"${focusHit ? "" : " disabled"}>${focusHit ? "去这一周并处理" : "TIM 里没有这一周"}</button>`;
        }
        const listItems = currentPlan.weeks.map((week) => {
          const hit = weeks.find((w) => w.weekEnd === week.weekEnd);
          const pre = queueState.pre[week.weekEnd];
          const state = queueState.states[week.weekEnd] || "pending";
          const dot = state === "saved" ? "✓" : state === "applied" ? "●" : "○";
          const stateText = state === "saved" ? "已生效" : state === "applied" ? "待保存" : "待处理";
          const proc = hit && hit.processed ? ' <span class="queue-tag">Processed</span>' : "";
          const focusClass = week.weekEnd === focusWeek.weekEnd ? " focus" : "";
          return `<button class="wizard-item ${state}${focusClass}" type="button" data-action="queueFocus" data-weekend="${escapeHtml(week.weekEnd)}">
            <span class="wizard-dot">${dot}</span>
            <span class="wizard-item-main"><b>${escapeHtml(weekLabel(week.weekEnd))}${proc}</b><small>${escapeHtml(pre ? pre.text : "核对中…")}</small></span>
            <span class="wizard-item-state">${stateText}</span>
          </button>`;
        }).join("");
        const percent = total ? Math.round((done / total) * 100) : 0;
        const html = `<div class="wizard">
          <div class="wizard-head"><strong>修订进度</strong><span>${done}/${total} 周已生效</span></div>
          <div class="wizard-bar"><i style="width:${percent}%"></i></div>
          <div class="wizard-focus ${focusState}">
            <div class="wizard-focus-head"><b>第 ${focusIndex + 1}/${total} 周 · ${escapeHtml(weekLabel(focusWeek.weekEnd))}</b>${chips}</div>
            <div class="wizard-pre ${preKind}">${escapeHtml(preText)}</div>
            ${diffHtml}
            <div class="wizard-actions">${primary}${mark}</div>
            <div class="wizard-hint">${escapeHtml(wizardHint(focusState, isPage, focusHit, focusWeek.weekEnd))}</div>
          </div>
          <div class="wizard-list">${listItems}</div>
        </div>`;
        if (html !== queueHtmlSig) {
          queueEl.innerHTML = html;
          queueHtmlSig = html;
        }
      }
      async function fetchWeekRows(id) {
        const data = await apiJson("/@gw/admin-api/timesheet/info/item/get-info", {
          method: "POST",
          body: {
            timesheetId: id,
            gpn: null,
            weekEnd: null
          },
        });
        const items = Array.isArray(data && data.itemList) ? data.itemList : [];
        return items.filter((item) => item && (item.engCode || dayFields.some((day) => parseNumber(item[day]))));
      }
      async function preflightPlanWeeks() {
        if (queueBusy) return;
        if (!ensureQueueState()) return;
        const todo = currentPlan.weeks.filter((week) => {
          const pre = queueState.pre[week.weekEnd];
          return !pre || pre.sig !== planWeekSig(week);
        });
        if (!todo.length) return;
        queueBusy = true;
        const weeks = historyWeeks();
        try {
          for (let index = 0; index < todo.length; index += 1) {
            const week = todo[index];
            setHistoryState(`正在核对 ${index + 1}/${todo.length}：${weekLabel(week.weekEnd)}…`, "");
            const hit = weeks.find((w) => w.weekEnd === week.weekEnd);
            const sig = planWeekSig(week);
            if (!hit) {
              queueState.pre[week.weekEnd] = { sig, kind: "warn", text: "TIM 周列表里没有这一周" };
            } else {
              try {
                const rows = await fetchWeekRows(hit.id);
                const diff = await previewOrApplyPlan(currentPlan, week, { preflight: true, table: rows });
                const changes = Array.isArray(diff.changes) ? diff.changes : [];
                const descList = Array.isArray(diff.descChanges) ? diff.descChanges : [];
                const conflictCount = Array.isArray(diff.descConflicts) ? diff.descConflicts.length : 0;
                const addedList = Array.isArray(diff.newEntries) ? diff.newEntries : [];
                const missCount = Array.isArray(diff.misses) ? diff.misses.length : 0;
                const ambiguousCount = Array.isArray(diff.ambiguous) ? diff.ambiguous.length : 0;
                const parts = [];
                if (changes.length) parts.push(`改 ${changes.length} 处工时`);
                if (descList.length) parts.push(`改 ${descList.length} 行描述`);
                if (addedList.length) parts.push(`新增 ${addedList.length} 行`);
                if (diff.clearRows) parts.push(`清 ${diff.clearRows} 行`);
                if (!parts.length) parts.push("与 TIM 一致");
                if (missCount) parts.push(`${missCount} 项转出已生效`);
                if (ambiguousCount) parts.push(`${ambiguousCount} 项找到多行`);
                if (conflictCount) parts.push(`${conflictCount} 项描述有多个候选`);
                const kind = ambiguousCount || conflictCount ? "warn" : changes.length || descList.length || addedList.length || diff.clearRows ? "diff" : "ok";
                const detail = [
                  ...descList.slice(0, 4).map((change) => ({ kind: "desc", eng: change.engCode, act: change.activity, from: change.from, to: change.to })),
                  ...changes.map((change) => ({ eng: change.engCode, act: change.activity, day: change.day, from: change.from, to: change.to })),
                ].slice(0, 8);
                queueState.pre[week.weekEnd] = {
                  sig,
                  kind,
                  text: parts.join(" · "),
                  detail,
                  changeCount: changes.length + descList.length,
                  desc: descList.length,
                  conflicts: conflictCount,
                  added: addedList.length,
                  addedHours: round1(addedList.reduce((sum, entry) => sum + totalHours(entry), 0)),
                  cleared: diff.clearRows || 0,
                };
                if (kind === "ok" && queueState.states[week.weekEnd] !== "saved") {
                  queueState.states[week.weekEnd] = "saved";
                  if (verifyWeekEnd === week.weekEnd) stopWeekVerify();
                }
              } catch (err) {
                queueState.pre[week.weekEnd] = { sig, kind: "warn", text: `核对失败：${(err && err.message) || err}` };
              }
            }
            saveQueueState();
            renderQueue();
          }
          const all = currentPlan.weeks.map((week) => queueState.pre[week.weekEnd]).filter(Boolean);
          const diffTotal = all.filter((pre) => pre.kind === "diff").length;
          const okTotal = all.filter((pre) => pre.kind === "ok").length;
          const warnTotal = all.filter((pre) => pre.kind === "warn").length;
          setHistoryState(`核对完成：${diffTotal} 周需要修改，${okTotal} 周已一致${warnTotal ? `，${warnTotal} 周需注意` : ""}。`, warnTotal ? "warn" : "ok");
        } finally {
          queueBusy = false;
        }
      }
      queueEl.addEventListener("click", async (event) => {
        const btn = event.target.closest("button[data-weekend]");
        if (!btn || btn.disabled) return;
        const weekEnd = btn.dataset.weekend;
        const action = btn.dataset.action;
        if (action === "queueFocus") {
          if (!ensureQueueState()) return;
          if (queueState.focus === weekEnd) return;
          queueState.focus = weekEnd;
          saveQueueState();
          renderQueue();
          return;
        }
        if (action === "queueSaved") {
          if (!ensureQueueState()) return;
          queueState.states[weekEnd] = "saved";
          if (verifyWeekEnd === weekEnd) stopWeekVerify();
          saveQueueState();
          renderQueue();
          setHistoryState(`${weekLabel(weekEnd)} 已标记保存。`, "ok");
          if (autorun.active && autorun.focus === weekEnd) autoAdvance(weekEnd);
          return;
        }
        if (action === "queueVerify") {
          await verifyWeek(weekEnd, { manual: true });
          return;
        }
        if (action === "queueApply") {
          await run("fill");
          if (pendingApplySignature) setHistoryState("再点一次「应用这一周」确认这次修改。", "warn");
          return;
        }
        if (action === "queueNext") {
          if (!ensureQueueState()) return;
          const next = nextTodoWeek(weekEnd);
          if (!next) {
            setHistoryState("所有周都已在 TIM 生效 ✓", "ok");
            return;
          }
          queueState.focus = next;
          saveQueueState();
          renderQueue();
          const hit = historyWeeks().find((w) => w.weekEnd === next);
          if (!hit) {
            setHistoryState(`TIM 周列表里没有 ${weekLabel(next)}，无法跳转。`, "warn");
            return;
          }
          if (pageWeekInfo().weekEnd === next) {
            setHistoryState(`已经在这一周（${weekLabel(next)}）。`, "");
            return;
          }
          setHistoryState(`正在跳到 ${weekLabel(next)}…`, "");
          jumpToWeek(hit.id);
          return;
        }
        if (action === "queueGo") {
          if (pageWeekInfo().weekEnd === weekEnd) {
            run("fill");
            return;
          }
          const hit = historyWeeks().find((w) => w.weekEnd === weekEnd);
          if (!hit) {
            setHistoryState("TIM 周列表里没有这一周，无法跳转。", "warn");
            return;
          }
          setHistoryState(`正在跳到 ${weekLabel(weekEnd)}…`, "");
          jumpToWeek(hit.id);
        }
      });
      historyBox.addEventListener("click", (event) => {
        const btn = event.target.closest("[data-autorun]");
        if (!btn) return;
        if (btn.dataset.autorun === "stop") stopAutorun("自动处理已停止。点「一键开始处理」可以继续。", "");
        else startAutorun();
      });
      function setHistoryState(message, kind = "") {
        historyStateEl.className = `eng-batch-status ${kind}`;
        historyStateEl.textContent = message;
      }
      function jumpToWeek(id) {
        location.assign(`${location.origin}/timesheet/settimesheet?timesheetId=${id}`);
      }
      function refreshHistoryWeek() {
        try {
          const page = pageWeekInfo();
          const vm = findTimesheetVm();
          const rows = vm.$data.tableData.filter((row) => !isBlankRow(row)).length;
          historyWeekEl.textContent = `当前页：${page.label} · ${rows} 行数据`;
          fillWeekPick();
          const ready = ensureQueueState();
          renderQueue();
          if (ready && !queueBusy) preflightPlanWeeks();
          if (ready) {
            if (verifyTimer && page.weekEnd !== verifyWeekEnd) stopWeekVerify();
            const focusWeekEnd = currentFocusWeek();
            if (!verifyTimer && page.weekEnd === focusWeekEnd && queueState.states[focusWeekEnd] === "applied") startWeekVerify(focusWeekEnd);
          }
          return page;
        } catch (err) {
          historyWeekEl.textContent = "当前页：未识别到 TIM 工时表";
          return null;
        }
      }
      function ensureHistoryTimer() {
        if (historyTimer) return;
        historyTimer = setInterval(() => {
          if (!historyBox.classList.contains("open")) return;
          refreshHistoryWeek();
        }, 2000);
      }

      function renderRawGrid(text) {
        if (currentPlan && currentPlan.mode === "target") {
          renderTargetPreview();
          return;
        }
        const rows = rowsFromText(text);
        if (!rows.length) {
          renderPastePrompt();
          setReadBadge(0, 0);
          preview.innerHTML = '<div class="empty">把 Excel 区域粘贴到上方后，这里会显示表格预览。</div>';
          return;
        }
        const displayRows = rows.slice(0, 80);
        const maxCols = Math.min(30, Math.max(...displayRows.map((row) => row.length), 1));
        const hasHeader = hasHeaderRow(rows);
        const semantic = !hasHeader && rows.some(looksLikeFullTemplateRow) ? ["Time Type", "Type", "EngCode", "Activity", "Description", "Loc1", "Loc2", ...currentWeekLabels().map((item) => item.label), "Total"] : null;
        const parsedEntries = looksLikeTimesheetClipboard(text) ? parseExcel(text) : [];
        const headers = Array.from({
          length: maxCols
        }, (_, index) => `<th>${escapeHtml(semantic?.[index] || columnName(index))}</th>`).join("");
        pasteZone.classList.add("has-data");
        pasteZone.innerHTML = '<span class="paste-icon" aria-hidden="true"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4 4L19 6"></path></svg></span><strong>数据已识别</strong><span>确认预览无误后，点击“一键填入 Timesheet 网页”</span>';
        const dataRowCount = parsedEntries.length || (hasHeader ? Math.max(rows.length - 1, 0) : rows.length);
        setReadBadge(dataRowCount, Math.max(...rows.map((row) => row.length), 1));
        const planSummary = currentPlan && currentPlan.mode === "delta"
          ? `<div class="summary"><div class="summary-title">修订数据：${currentPlan.weeks.length} 个周，合计 ${currentPlan.weeks.reduce((sum, week) => sum + week.total, 0).toFixed(1)} 小时</div></div>`
          : summaryHtml(parsedEntries);
        preview.innerHTML = `
        ${planSummary}
        <div class="table-scroll">
          <div class="table-caption">粘贴预览：${rows.length} 行，${Math.max(...rows.map((row) => row.length), 1)} 列</div>
          <table class="raw-table">
            <thead><tr><th class="row-index">#</th>${headers}</tr></thead>
            <tbody>
              ${displayRows.map((row, rowIndex) => `<tr><td class="row-index">${rowIndex + 1}</td>${Array.from({ length: maxCols }, (_, colIndex) => `<td title="${escapeHtml(row[colIndex] || "")}">${escapeHtml(row[colIndex] || "")}</td>`).join("")}</tr>`).join("")}
            </tbody>
          </table>
        </div>
      `;
    }
    function applyClipboardText(text, source = "剪贴板") {
      const clean = String(text || "").replace(/\0/g, "").trimEnd();
      if (!clean.trim() || clean === lastClipboardText || clean === textarea.value) return false;
      if (!looksLikeTimesheetClipboard(clean)) return false;
      lastClipboardText = clean;
      pendingDuplicateSignature = "";
      setFillState("idle");
      textarea.value = clean;
      if (viewMode === "rows") {
        viewMode = "plan";
        syncViewButtons();
      }
      updatePlanFromText(clean);
      renderRawGrid(clean);
      persistInput(clean);
      setStatus(`${source} 已识别`, "ok");
      runFieldCheck(clean, { autoFix: true });
      return true;
    }
    function keepCurrentDataNotice(source) {
      setStatus(textarea.value.trim()
        ? `${source} 不是 Timesheet 格式，已保持当前数据`
        : `${source} 不是 Timesheet 格式，请粘贴 Excel 工时区域`, "");
    }    async function pollClipboard() {      if (state.clipboardBusy || document.hidden || !document.hasFocus() || !navigator.clipboard?.readText) return false;      state.clipboardBusy = true;      state.lastClipboardPollAt = Date.now();      try {        if (navigator.permissions?.query) {          const permission = await navigator.permissions.query({ name: "clipboard-read" });          if (permission.state !== "granted") return false;        } else {          return false;        }        const text = await navigator.clipboard.readText();        return applyClipboardText(text, "剪贴板");      } catch {        return false;      } finally {        state.clipboardBusy = false;      }    }    function scheduleClipboardPoll() {      if (Date.now() - state.lastClipboardPollAt < 600) return;      setTimeout(pollClipboard, 0);    }    function startClipboardWatch() {      if (state.clipboardTimer) return;      state.clipboardTimer = setInterval(pollClipboard, 1500);      scheduleClipboardPoll();    }    function renderPreview(rows, warnings = []) {
      const labels = currentWeekLabels();
      preview.innerHTML = `
        ${summaryHtml(rows, "校验后汇总")}
        <div class="table-scroll">
          <table>
            <thead><tr><th>#</th><th>Time</th><th>Type</th><th>EngCode</th><th>Activity</th><th>Description</th><th>Loc</th>${labels.map((x) => `<th>${escapeHtml(x.label)}</th>`).join("")}<th>Total</th></tr></thead>
            <tbody>
              ${rows.slice(0, 80).map((row, index) => `<tr><td>${index + 1}</td><td>${escapeHtml(row.timeType)}</td><td>${escapeHtml(row.type)}</td><td>${escapeHtml(row.engCode)}</td><td>${escapeHtml(row.activity)}</td><td>${escapeHtml(row.description || "")}</td><td>${escapeHtml(row.loc1)}/${escapeHtml(row.loc2)}</td>${labels.map((x) => `<td>${escapeHtml(row[x.day] || "")}</td>`).join("")}<td>${escapeHtml(row.rowTotal)}</td></tr>`).join("")}
            </tbody>
          </table>
        </div>
      `;
      if (warnings.length) setStatus(`可填写，有 ${warnings.length} 条提醒`, "");
      else setStatus(`${rows.length} 行 / ${rows.reduce((sum, row) => sum + parseNumber(row.rowTotal), 0).toFixed(1)} 小时`, "ok");
    }
  async function ensureText() {
    if (textarea.value.trim()) return textarea.value;
    if (!navigator.clipboard?.readText) return textarea.value;
    if (navigator.permissions?.query) {
      try {
        const permission = await navigator.permissions.query({
          name: "clipboard-read"
        });
        if (permission.state !== "granted") return textarea.value;
      } catch {
        return textarea.value;
      }
    } else {
      return textarea.value;
    }
    const text = await navigator.clipboard.readText();
    if (text.trim() && looksLikeTimesheetClipboard(text)) applyClipboardText(text, "剪贴板");
    return textarea.value;
  }
  async function run(action) {
    try {
      if (action !== "rollforward") pendingRollforward = false;
      if (action !== "reset") pendingReset = false;
      if (action !== "engAdd") pendingEngSignature = "";
      if (action === "check") {
        descriptionCheck.run();
        return;
      }
      if (action === "close") {
        cleanupPanel();
        return;
      }
      if (action === "template") {
        setFillState("loading");
        try {
          const fileName = await downloadExcelTemplate((message) => setStatus(message, ""));
          setStatus(`模板已下载：${fileName}`, "ok");
        } finally {
          setFillState("idle");
        }
        return;
      }
      if (action === "undo") {
        const result = undo();
        setStatus(`已撤销到上一步（${result.restored} 行，未保存）`, "ok");
        refreshDescBar();
        setTimeout(() => descriptionCheck.run(), 80);
        return;
      }
      if (action === "reset") {
        const page = pageWeekInfo();
        const snapshot = state.weekSnapshots.get(page.weekEnd);
        if (!snapshot) {
          setStatus(`本周（${weekLabel(page.weekEnd)}）还没有 Copilot 的修改记录，无需重置。快照在第一次应用时保存。`, "warn");
          return;
        }
        const others = [...state.weekSnapshots.keys()].filter((key) => key !== page.weekEnd);
        if (!pendingReset) {
          pendingReset = true;
          setTimeout(() => {
            pendingReset = false;
          }, 8000);
          setStatus(`再点一次「重置」：把 ${weekLabel(page.weekEnd)} 强制恢复到本次会话第一次修改前的状态（只改页面，不保存）。${others.length ? `另有 ${others.length} 周（${others.slice(0, 3).map(weekLabel).join("、")}）也有快照，切到对应周后可以分别重置。` : ""}`, "warn");
          return;
        }
        pendingReset = false;
        const result = forceResetWeek();
        if (result.noop) {
          setStatus("本周页面和初始状态一致，没有需要重置的内容。", "");
          return;
        }
        setStatus(`已把本周恢复到初始状态（${result.rows} 行，未保存）${result.others.length ? `；另有 ${result.others.length} 周快照，切到对应周后可分别重置` : ""}`, "ok");
        setTimeout(() => descriptionCheck.run(), 80);
        return;
      }
      if (action === "history") {
        historyBox.classList.toggle("open");
        if (historyBox.classList.contains("open")) {
          refreshHistoryWeek();
          ensureHistoryTimer();
          setHistoryState("", "");
        }
        setTwoCol(historyBox.classList.contains("open"));
        renderAutorun();
        return;
      }
      if (action === "tutorial") {
        tutorial.hidden = false;
        tutorial.scrollTop = 0;
        return;
      }
      if (action === "tutorialClose") {
        tutorial.hidden = true;
        return;
      }
      if (action === "update") {
        checkUpdate();
        return;
      }
      if (action === "histJump") {
        const vm = findTimesheetVm();
        const id = weekPickEl.value;
        if (!id) {
          setHistoryState("周列表还没读出来，等一会儿再试。", "warn");
          return;
        }
        if (vm && String(vm.$data.timesheetId) === String(id)) {
          setHistoryState("已经在这一周了。", "");
          return;
        }
        setHistoryState("正在跳到所选周…", "");
        jumpToWeek(id);
        return;
      }
      if (action === "histHome") {
        setHistoryState("正在刷新回到本周…", "");
        const home = `${location.origin}/timesheet/current-timesheet`;
        if (location.href === home) location.reload();
        else location.assign(home);
        return;
      }
      if (action === "engBatch") {
        engBatchBox.classList.toggle("open");
        if (engBatchBox.classList.contains("open")) {
          engBatchInput.focus();
        } else {
          pendingEngSignature = "";
        }
        return;
      }
      if (action === "engClear") {
        engBatchInput.value = "";
        setEngBatchStatus("");
        engBatchInput.focus();
        return;
      }
      if (action === "engAdd") {
        const codes = parseEngCodeList(engBatchInput.value);
        if (!codes.length) {
          setEngBatchStatus("先粘贴项目编号：一行一个，也支持逗号、空格、分号分隔。", "warn");
          engBatchInput.focus();
          return;
        }
        const signature = codes.join(",");
        if (pendingEngSignature !== signature) {
          pendingEngSignature = signature;
          setEngBatchStatus(`识别到 ${codes.length} 个编号：${codes.slice(0, 12).join("、")}${codes.length > 12 ? "…" : ""}。点「加入项目清单」会调用 TIM 自己的 Add Engagement，加入你的项目清单（不会提交工时）；再点一次确认。`, "warn");
          return;
        }
        pendingEngSignature = "";
        setFillState("loading");
        try {
          const result = await batchAddEngagements(codes, (message) => setEngBatchStatus(message, ""));
          const parts = [];
          if (result.added.length) parts.push(`已加入 ${result.added.length} 个`);
          if (result.failed.length) parts.push(`${result.failed.length} 个失败：${result.failed.slice(0, 4).map((item) => `${item.code}${item.msg ? `（${item.msg}）` : ""}`).join("、")}${result.failed.length > 4 ? "…" : ""}`);
          if (result.unknown.length) parts.push(`${result.unknown.length} 个不在你的 TIM 项目清单里：${result.unknown.slice(0, 6).join("、")}${result.unknown.length > 6 ? "…" : ""}`);
          const summary = parts.join("；") || "没有可添加的编号。";
          const kind = result.failed.length || result.unknown.length ? "warn" : "ok";
          setEngBatchStatus(summary, kind);
          setStatus(`批量加项目：${summary}`, kind);
          if (result.added.length) state.myEng.loadedAt = 0;
        } finally {
          setFillState("idle");
        }
        return;
      }
      if (action === "rollforward") {
        setFillState("loading");
        const result = await rollforwardFromLastWeek({
          force: pendingRollforward
        });
        if (result.needConfirm) {
          pendingRollforward = true;
          setFillState("idle");
          setStatus(`本周已有 ${result.existing} 行数据，再点一次「沿用上周」确认追加（上周 ${result.source} 行）`, "warn");
          return;
        }
        pendingRollforward = false;
        setFillState("success");
        setStatus(`已沿用上周 ${result.source} 行（未保存）${result.reused ? `，复用空行 ${result.reused}` : ""}`, "ok");
        setTimeout(() => descriptionCheck.run(), 80);
        setTimeout(() => setFillState("idle"), 1500);
        return;
      }
      if (action === "fill") {
        setFillState("loading");
        const text = await ensureText();
        if (!currentPlan) updatePlanFromText(text);
        if (fieldBusy) {
          setFillState("idle");
          setStatus("正在核对字段，稍等一下再点。", "");
          return;
        }
        await runFieldCheck(textarea.value || text, { autoFix: false });
        if (pendingFieldIssues.length) {
          setFillState("idle");
          setStatus(`还有 ${pendingFieldIssues.length} 处字段和 TIM 不一致，先在「字段体检」里点选修正，再应用。`, "warn");
          fieldCheck.scrollIntoView?.({
            block: "nearest"
          });
          return;
        }
        const plan = currentPlan;
        if (plan && (plan.mode === "target" || plan.mode === "delta" || plan.mode === "absolute") && plan.weeks.length) {
          const page = pageWeekInfo();
          const onPage = page.weekEnd ? plan.weeks.find((item) => item.weekEnd === page.weekEnd) : null;
          const week = onPage || plan.weeks.find((item) => item.weekEnd === activeWeek) || plan.weeks[0];
          activeWeek = week.weekEnd;
          let result = await previewOrApplyPlan(plan, week, { confirm: pendingApplySignature }, setStatus);
          if (result.noop) {
            pendingApplySignature = "";
            setFillState("idle");
            if (result.misses && result.misses.length) {
              setStatus(`与当前页面一致；${result.misses.length} 项转出记录的工时已换到别处（页面没有这一项的旧行），无需处理（${weekLabel(week.weekEnd)}）。`, "ok");
            } else {
              setStatus(`与当前页面一致，没有需要修改的内容（${weekLabel(week.weekEnd)}）。`, "ok");
            }
            return;
          }
          if (result.needConfirm) {
            const descOnly = result.descChanges.length > 0 && !result.changes.length && !result.newEntries.length && !result.clearRows && !result.descConflicts.length && !result.ambiguous.length && !result.shortfalls.length;
            if (descOnly) {
              result = await previewOrApplyPlan(plan, week, { confirm: result.signature }, setStatus);
            } else {
              pendingApplySignature = result.signature;
              setFillState("confirmApply");
              const parts = [`将修改 ${result.changes.length} 处工时${result.descChanges.length ? `、改 ${result.descChanges.length} 行描述` : ""}${result.newEntries.length ? `、新增 ${result.newEntries.length} 行` : ""}（${weekLabel(week.weekEnd)}）`];
              if (result.ambiguous.length) parts.push(`${result.ambiguous.length} 项找到多行，按第一行处理`);
              if (result.descConflicts.length) parts.push(`${result.descConflicts.length} 项描述有多个候选，将跳过`);
              if (result.shortfalls.length) parts.push(`${result.shortfalls.length} 处会扣减到 0`);
              if (result.clearRows) parts.push(`${result.clearRows} 行会扣到 0 并清除（TIM 不接受 0 小时行）`);
              if (result.misses.length) parts.push(`${result.misses.length} 项转出记录无需处理（页面无旧行）`);
              const sample = result.descChanges.slice(0, 2).map((change) => `「${change.from || "空"}→${change.to}」`).join("、");
              if (sample) parts.push(`描述示例：${sample}${result.descChanges.length > 2 ? " 等" : ""}`);
              setStatus(`${parts.join("；")}。核对无误后再点一次确认。`, "warn");
              return;
            }
          }
          pendingApplySignature = "";
          refreshSummary();
          setTimeout(() => descriptionCheck.run(), 80);
          const done = [];
          if (result.changes) done.push(`改 ${result.changes} 处工时`);
          if (result.descChanged) done.push(result.changes || result.added || result.cleared ? `改 ${result.descChanged} 行描述` : `改 ${result.descChanged} 行描述（工时未动）`);
          if (result.added) done.push(`新增 ${result.added} 行`);
          if (result.cleared) done.push(`清除 ${result.cleared} 行`);
          const notes = [];
          if (result.ambiguous) notes.push(`${result.ambiguous} 项按第一行处理`);
          if (result.descConflicts) notes.push(`${result.descConflicts} 项描述有多个候选，已跳过`);
          if (result.shortfalls) notes.push(`${result.shortfalls} 处扣减到 0`);
          if (result.misses) notes.push(`${result.misses} 项转出记录无需处理`);
          setStatus(`${done.length ? done.join("，") : "没有修改"}（未保存，请手动保存）${notes.length ? `；${notes.join("；")}` : ""}`, "ok");
          verifyAppliedWeek(result);
          markQueueApplied(week.weekEnd);
          setFillState("success");
          setTimeout(() => setFillState("idle"), 1800);
          return;
        }
        const result = await validateAndBuild(text, setStatus);
        renderPreview(result.rows, result.warnings);
        const signature = fillSignature(result.rows);
        const duplicates = detectDuplicateHours(result.rows);
        if (duplicates.length && pendingDuplicateSignature !== signature) {
          pendingDuplicateSignature = signature;
          setFillState("confirmDuplicate");
          setStatus(duplicateMessage(duplicates), "warn");
          return;
        }
        pendingDuplicateSignature = "";
        const appended = appendRows(result.rows);
        refreshSummary();
        setTimeout(() => descriptionCheck.run(), 80);
        setStatus(`已填写 ${appended.added} 行`, "ok");
        setFillState("success");
        setTimeout(() => setFillState("idle"), 1500);
        return;
      }
    } catch (err) {
      console.error(err);
      if (action === "fill" || action === "rollforward") setFillState("error");
      const message = err.message || String(err);
      setStatus(/Cannot find BOM timesheet Vue model/.test(message) ? "TIM 表格还没加载完，等页面里出现工时表后再试。" : message, "error");
    }
  }

  function cleanupPanel() {
    window.removeEventListener("focus", focusHandler);
    document.removeEventListener("visibilitychange", visibilityHandler);
    document.removeEventListener("pointerdown", activityHandler, true);
    document.removeEventListener("keydown", activityHandler, true);
    document.removeEventListener("paste", documentPasteHandler, true);
    head.removeEventListener("pointerdown", startDrag);
    if (dragMoveHandler) document.removeEventListener("pointermove", dragMoveHandler, true);
    if (dragUpHandler) document.removeEventListener("pointerup", dragUpHandler, true);
    dragMoveHandler = null;
    dragUpHandler = null;
    if (resizeGrip) resizeGrip.removeEventListener("pointerdown", startResize);
    if (gripMoveHandler) document.removeEventListener("pointermove", gripMoveHandler, true);
    if (gripUpHandler) document.removeEventListener("pointerup", gripUpHandler, true);
    gripMoveHandler = null;
    gripUpHandler = null;
    window.removeEventListener("resize", clampOnViewportChange);
    if (vmWatchTimer) {
      clearInterval(vmWatchTimer);
      vmWatchTimer = null;
    }
    state.focusHandler = null;
    state.visibilityHandler = null;
    state.activityHandler = null;
    state.documentPasteHandler = null;
    if (state.clipboardTimer) {
      clearInterval(state.clipboardTimer);
      state.clipboardTimer = null;
    }
    if (historyTimer) {
      clearInterval(historyTimer);
      historyTimer = null;
    }
    if (autorunTimer) {
      clearInterval(autorunTimer);
      autorunTimer = null;
    }
    if (updatePollTimer) {
      clearInterval(updatePollTimer);
      updatePollTimer = null;
    }
    stopWeekVerify();
    if (descRuleTimer) {
      clearTimeout(descRuleTimer);
      descRuleTimer = null;
    }
    document.removeEventListener("pointerdown", menuOutsideHandler, true);
    window.removeEventListener("timcopilot:notices", noticesHandler);
    uninstallSystemErrorHooks();
    root.remove();
    delete window.__bomSmartFillPanel;
  }
  root.addEventListener("click", (event) => {
    const action = event.target?.closest?.("[data-action]")?.dataset?.action;
    if (action) run(action);
  }); pasteZone.addEventListener("paste", (event) => {
    const text = event.clipboardData?.getData("text/plain") || "";
    if (!text) return;
    event.preventDefault();
    if (!applyClipboardText(text, "粘贴内容")) keepCurrentDataNotice("粘贴内容");
  });
  const documentPasteHandler = (event) => {
    if (root.contains(event.target)) return;
    const text = event.clipboardData?.getData("text/plain") || "";
    if (!text || !looksLikeTimesheetClipboard(text)) return;
    const target = event.target;
    const tag = String(target?.tagName || "").toLowerCase();
    const editable = target?.isContentEditable || ["input", "textarea", "select"].includes(tag);
    if (editable) return;
    event.preventDefault();
    applyClipboardText(text, "粘贴内容");
  }; state.documentPasteHandler = documentPasteHandler; pasteZone.addEventListener("dragover", (event) => {
    event.preventDefault();
    pasteZone.classList.add("paste-zone--active");
  }); pasteZone.addEventListener("dragleave", () => pasteZone.classList.remove("paste-zone--active")); pasteZone.addEventListener("drop", (event) => {
    const text = event.dataTransfer?.getData("text/plain") || "";
    pasteZone.classList.remove("paste-zone--active");
    if (!text) return;
    event.preventDefault();
    if (!applyClipboardText(text, "拖入内容")) keepCurrentDataNotice("拖入内容");
  });
  const focusHandler = () => scheduleClipboardPoll();
  const visibilityHandler = () => {
    if (!document.hidden) scheduleClipboardPoll();
  };
  const activityHandler = () => scheduleClipboardPoll(); state.focusHandler = focusHandler; state.visibilityHandler = visibilityHandler; state.activityHandler = activityHandler; pasteZone.addEventListener("click", () => {
    pasteZone.focus();
    scheduleClipboardPoll();
  }); head.addEventListener("pointerdown", startDrag); window.addEventListener("focus", focusHandler); document.addEventListener("visibilitychange", visibilityHandler); document.addEventListener("pointerdown", activityHandler, true); document.addEventListener("keydown", activityHandler, true); document.addEventListener("paste", documentPasteHandler, true); textarea.addEventListener("input", () => {
    pendingDuplicateSignature = "";
    setFillState("idle");
    updatePlanFromText(textarea.value);
    renderRawGrid(textarea.value);
    persistInput(textarea.value);
    scheduleFieldCheck(textarea.value);
  }); descModeEl.addEventListener("change", () => {
    descRule.mode = descModeEl.value === "uniform" ? "uniform" : "replace";
    descBar.classList.toggle("uniform", descRule.mode === "uniform");
    storeDescRule();
    refreshDescBar();
    scheduleDescPlanRebuild();
  });
  [descFromEl, descToEl].forEach((input) => input.addEventListener("input", () => {
    descRule.from = descFromEl.value;
    descRule.to = descToEl.value;
    storeDescRule();
    refreshDescBar();
    scheduleDescPlanRebuild();
  })); const workWrap = document.createElement("div");
  workWrap.className = "work";
  const colA = document.createElement("div");
  colA.className = "col col-a";
  const colB = document.createElement("div");
  colB.className = "col col-b";
  workWrap.appendChild(colA);
  workWrap.appendChild(colB);
  root.insertBefore(workWrap, root.querySelector(".bottom"));
  [root.querySelector(".paste-wrap"), descBar].forEach((node) => { if (node) colA.appendChild(node); });
  colA.appendChild(historyBox);
  [weekBar, engBatchBox, fieldCheck].forEach((node) => { if (node) colA.appendChild(node); });
  colB.appendChild(root.querySelector(".preview-shell"));
  document.body.appendChild(root); renderRawGrid(""); setStatus("", ""); loadDescRule(); restoreInput(); restorePanelRect(); loadAutorun();
  try {
    const pendingResult = JSON.parse(localStorage.getItem("bomCopilot.updateResult") || "null");
    if (pendingResult && Number(pendingResult.at) && Date.now() - Number(pendingResult.at) < 120000) {
      localStorage.removeItem("bomCopilot.updateResult");
      applyUpdateResult(pendingResult);
    }
  } catch {}
  if (autorun.active) {
    historyBox.classList.add("open");
    ensureHistoryTimer();
    ensureAutorunTimer();
    setTwoCol(true);
    renderAutorun();
    autorunRetry = { at: Date.now(), n: 0 };
    setTimeout(autorunStep, 1500);
  }
  pasteZone.focus(); startClipboardWatch();
  const resizeGrip = root.querySelector(".resize-grip");
  if (resizeGrip) resizeGrip.addEventListener("pointerdown", startResize);
  window.addEventListener("resize", clampOnViewportChange);
  let vmWatchTimer = null;
  let vmWatchTicks = 0;
  const vmWatchTick = () => {
    vmWatchTicks += 1;
    if (vmWatchTicks > 240) {
      clearInterval(vmWatchTimer);
      vmWatchTimer = null;
      return;
    }
    if (!hasTimesheetVm()) return;
    clearInterval(vmWatchTimer);
    vmWatchTimer = null;
    try {
      if (String(textarea.value || "").trim()) updatePlanFromText(textarea.value);
      refreshDescBar();
      scheduleFieldCheck(textarea.value);
      if (!String(status.textContent || "").trim() || status.textContent === "正在读取本周表格…") {
        setStatus("已读到本周表格，可以粘贴 Excel 数据。", "");
      }
      if (autorun.active) autorunStep();
    } catch {}
  };
  if (hasTimesheetVm()) {
    if (!String(status.textContent || "").trim()) setStatus("已读到本周表格，可以粘贴 Excel 数据。", "");
    if (autorun.active) setTimeout(autorunStep, 600);
  } else {
    setStatus("正在读取本周表格…", "");
    vmWatchTimer = setInterval(vmWatchTick, 500);
  }
  return {
    root,
    simulateSystemError,
    destroy() {
      cleanupPanel();
    },
  };
}

function destroy() {
  try { window.__bomSmartFillPanel?.destroy?.(); } catch {}
  if (state.clipboardTimer) {
    clearInterval(state.clipboardTimer);
    state.clipboardTimer = null;
  }
  if (state.focusHandler) {
    window.removeEventListener("focus", state.focusHandler);
    state.focusHandler = null;
  }
  if (state.visibilityHandler) {
    document.removeEventListener("visibilitychange", state.visibilityHandler);
    state.visibilityHandler = null;
  }
  if (state.activityHandler) {
    document.removeEventListener("pointerdown", state.activityHandler, true);
    document.removeEventListener("keydown", state.activityHandler, true);
    state.activityHandler = null;
  }
  if (state.documentPasteHandler) {
    document.removeEventListener("paste", state.documentPasteHandler, true);
    state.documentPasteHandler = null;
  }
  document.querySelector("#bom-smart-fill-panel")?.remove();
  delete window.__bomSmartFill;
  delete window.__bomSmartFillPanel;
}
window.__bomSmartFill = {
  parseExcel,
  parseDatedSheet,
  buildPlan,
  previewOrApplyPlan,
  pageWeekInfo,
  rollforward: (options) => rollforwardFromLastWeek(options),
  validateAndBuild,
  appendRows,
  undo,
  makeTemplate,
  downloadExcelTemplate,
  inspectSheet,
  loadMyEngLists,
  forceResetWeek,
  batchAddEngagements,
  parseEngCodeList,
  simulateSystemError: (text) => window.__bomSmartFillPanel?.simulateSystemError?.(text),
  destroy,
}; function bootPanel() {
  if (window.__bomSmartFillPanel) return;
  if (!/\/timesheet\//.test(location.pathname)) return;
  try {
    window.__bomSmartFillPanel = createPanel();
    console.log("[BOM-SMART-FILL] ready. Panel opened.");
  } catch (err) {
    console.error("[BOM-SMART-FILL] panel boot failed:", err);
  }
}
if (document.body) bootPanel();
else document.addEventListener("DOMContentLoaded", bootPanel, { once: true });
})())