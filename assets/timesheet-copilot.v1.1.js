void((() => {
    if (window.__bomSmartFill?.destroy) window.__bomSmartFill.destroy();
    const APP_VERSION = "v1.5.0";
    const STORAGE_KEY = "bomCopilot.v1.1.lastInput";
    const dayFields = ["saturday", "sunday", "monday", "tuesday", "wednesday", "thursday", "friday"];
    const dayByIndex = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
    const state = {
      cache: {
        engLists: new Map(),
        lookups: new Map(),
        locations: new Map(),
      },
      undoStack: [],
      weekSnapshots: new Map(),
      receipts: new Map(),
      systemErrors: [],
      myEng: { byCode: new Map(), loadedAt: 0 },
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
      if (key === "c" || key === "chargeable") return "C";
      if (key === "p" || key === "authorizedproject" || key === "authorisedproject") return "P";
      if (key === "n" || key === "nonchargeable") return "N";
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
      const numeric = Number(value);
      if (Number.isFinite(numeric)) return numeric;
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
        #bom-copilot-toast { position: fixed; left: 50%; bottom: 28px; transform: translate(-50%, 0); z-index: 2147483643; max-width: min(560px, 90vw); pointer-events: none; padding: 10px 16px; border-radius: 12px; background: rgba(6,106,97,.96); color: #fff; font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif; box-shadow: 0 14px 34px rgba(16,24,40,.28); animation: bomToastIn .22s ease; pointer-events: none; }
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
        xhr.__copilotRead = true;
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
      const roots = visible("#app, .app-main, body").map((el) => el.__vue__).filter(Boolean);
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
      if (foundScore < 35) document.querySelectorAll("*").forEach((el) => visit(el.__vue__));
      if (!found) throw new Error("尚未找到 TIM 工时表。");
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


    const dayNames = ["周六", "周日", "周一", "周二", "周三", "周四", "周五"];
    const dayLabel = (day) => dayNames[dayFields.indexOf(day)] || day;

    function isHeader(headers) {
      return headers.some((header) => /^(timetype|engcode|engagement(code|type)?|project(code)?|activity(code)?|engagementactivitycode|transactiondate|chargehours|weekend(ing|date)?)$/.test(header))
        && headers.some((header) => /^(type|engtype|timetype|activity(code)?|engagementactivitycode|loc1|loc2|desc(ription)?|transactiondate|chargehours|hours|date|sat|sun|mon|tue|wed|thu|fri)/.test(header));
    }

    // Never extract a numeric fragment from a pasted duration or formula.
    function sheetHours(value, rowNo, day = "", signed = false) {
      const raw = String(value ?? "").trim();
      if (!raw) return 0;
      const n = Number(raw);
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw) || !Number.isFinite(n) ||
          (!signed && n < 0) || Math.abs(n) > 24 || Math.abs(n - round1(n)) > 1e-7) {
        throw new Error(`第 ${rowNo} 行${dayLabel(day)}工时「${raw}」无效，请输入${signed ? "-24 至 24" : "0 至 24"}之间的数字，最多一位小数。`);
      }
      return round1(n);
    }

    function sheetDate(value, rowNo, field) {
      const raw = String(value ?? "").trim();
      const iso = /^\d{5}$/.test(raw)
        ? new Date((Number(raw) - 25569) * 86400000).toISOString().slice(0, 10)
        : isoDate(raw);
      const date = new Date(`${iso}T12:00:00`);
      if (!iso || !Number.isFinite(date.getTime()) || isoDate(date) !== iso) {
        throw new Error(`第 ${rowNo} 行${field}「${raw || "空"}」无效，请使用 YYYY-MM-DD。`);
      }
      return iso;
    }

    function readCycle(value, rowNo) {
      return String(value || "").trim() ? sheetDate(value, rowNo, "周结束日期") : "";
    }

    function parseExcel(text) {
      const rows = String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter((line) => line.trim()).map((line) => splitLine(line).map((cell) => cell.trim()));
      if (!rows.length) return [];
      const headers = rows[0].map(normalizeHeader);
      const hasHeader = isHeader(headers) && !looksLikeFullTemplateRow(rows[0]) && !projectCodeFrom(rows[0][0]);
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
        day: dayFromText(rows[0][index]),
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
          weekEnd: readCycle(row[col.weekEnd], index + 2),
          hoursByDay: Object.fromEntries(dayFields.map((day) => [day, 0])),
        };
        dayCols.forEach(({
          day,
          index: dayIndex
        }) => {
          entry.hoursByDay[day] = sheetHours(row[dayIndex], index + (hasHeader ? 2 : 1), day);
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
        const selected = vm.$data.weekPage?.total?.find?.((w) => w?.id != null && String(w.id) === String(vm.$data.timesheetId));
        const weekEnd = isoDate(headerText) || isoDate(vm.$data.currentWeekEnd) || isoDate(vm.$data.weekEnd) || isoDate(selected?.weekEnd || selected?.weekEndStr);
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
      if (looksLikeFullTemplateRow(rows[0]) || projectCodeFrom(rows[0][0])) return [];
      if (col.date < 0 && (col.hours < 0 || headers.some((name) => /^(sat|sun|mon|tue|wed|thu|fri)/.test(name)))) return [];
      if (col.date < 0 || col.hours < 0 || col.engCode < 0) {
        throw new Error("修订表缺列，请包含 EngCode、TransactionDate 和 ChargeHours。");
      }
      const defaults = modelDefaults();
      const entries = [];
      rows.slice(1).forEach((row, index) => {
        if (!row.some(Boolean)) return;
        const rowNo = index + 2;
        const date = sheetDate(row[col.date], rowNo, "交易日期");
        const cycle = readCycle(row[col.weekEnd], rowNo);
        if (cycle && cycle !== weekEndOf(date)) {
          throw new Error(`第 ${rowNo} 行交易日期 ${date} 与周结束日期 ${cycle} 不一致，请核对所属周。`);
        }
        const engCode = projectCodeFrom(row[col.engCode]) || row[col.engCode] || "";
        if (!engCode) throw new Error(`第 ${rowNo} 行缺少 EngCode，请先选择项目。`);
        if (!row[col.hours]) throw new Error(`第 ${rowNo} 行没有工时，请补齐或删除该行。`);
        let hours = sheetHours(row[col.hours], rowNo, "", true);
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
          weekEnd: cycle || weekEndOf(date),
          date,
          hours,
          transferIn: /transfer\s*in/i.test(amend),
        });
      });
      return entries;
    }

    function normDesc(value) {
      return String(value ?? "").normalize("NFKC").replace(/[\u200B-\u200D\uFEFF]/g, "").replace(/\s+/g, " ").trim();
    }

    // These are accounting dimensions, not optional tie-breakers.
    function rowFields(item) {
      return [
        String(item.timeType || "").trim().padStart(2, "0"), item.type ? normalizeType(item.type) : "", String(item.engCode || "").trim(),
        normalizeActivity(item.activity), normalizeLoc1(item.loc1), String(item.loc2 || "").trim().toUpperCase(),
      ];
    }

    function planKey(item) {
      return JSON.stringify([...rowFields(item), normDesc(item.description)]);
    }

    function dailyValues(item) {
      const cells = item.netByDay || item.dayDeltas || item.hoursByDay || item;
      return dayFields.map((day) => round1(parseNumber(cells[day])));
    }

    function rowSignature(row) {
      return JSON.stringify([planKey(row), dailyValues(row)]);
    }

    // The server can re-order rows and omit blank input rows. Keep multiplicity.
    function pageTableSignature(rows) {
      return JSON.stringify(rows.filter((row) => !isBlankRow(row)).map(rowSignature).sort());
    }

    function targetOf(item) {
      return { ...item, ...item.override };
    }

    function originalOf(item) {
      return { ...item, description: item.originalDescription ?? (item.descriptionFrom || item.description) };
    }

    function planWeekSig(week, sourceOnly = false) {
      const detail = (week.items || week.entries || []).map((item) => {
        const source = [planKey(originalOf(item)), dailyValues(item)];
        if (!sourceOnly) source.push(planKey(targetOf(item)), item.match || null, [...(item.creditDays || [])].sort());
        return JSON.stringify(source);
      });
      return JSON.stringify([week.weekEnd, week.mode, detail.sort()]);
    }

    function weekKey(vm = findTimesheetVm()) {
      return JSON.stringify([String(vm.$data.timesheetId ?? ""), pageWeekInfo().weekEnd]);
    }

    function totalOfRows(rows) {
      return round1(rows.reduce((sum, row) => sum + dailyValues(row).reduce((a, b) => a + b, 0), 0));
    }

    function readSession(key, fallback = null) {
      try { return JSON.parse(sessionStorage.getItem(key)) ?? fallback; } catch { return fallback; }
    }

    function writeSession(key, value) {
      try {
        if (value == null) sessionStorage.removeItem(key);
        else sessionStorage.setItem(key, JSON.stringify(value));
        return true;
      } catch { return false; }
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
              originalDescription: rawDescription,
              descriptionFrom: "",
              loc1: item.loc1,
              loc2: item.loc2,
              weekEnd: item.weekEnd,
              netByDay: Object.fromEntries(dayFields.map((day) => [day, 0])),
              sources: [],
              creditDays: [],
            });
          }
          const entry = group.get(key);
          const day = dayByIndex[new Date(`${item.date}T12:00:00`).getDay()];
          entry.netByDay[day] = round1((entry.netByDay[day] || 0) + item.hours);
          entry.sources.push(item.sourceIndex);
          if (item.transferIn) entry.creditDays.push(day);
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
        if (!weeks.length) return { mode: "empty", weeks: [], count: dated.length };
        return {
          mode: "target",
          weeks
        };
      }
      const entries = parseExcel(text);
      if (!entries.length) throw new Error("未找到工时记录，请粘贴包含项目、活动和工时的 Excel 区域。");
      const hasWeek = entries.some((entry) => entry.weekEnd);
      if (!hasWeek) return {
        mode: "legacy",
        weeks: [],
        entries
      };
      if (entries.some((entry) => !entry.weekEnd)) throw new Error("部分记录缺少周结束日期，请补齐后再应用。");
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


    function capturePage(vm = findTimesheetVm()) {
      const rows = vm.$data.tableData;
      if (!Array.isArray(rows)) throw new Error("TIM 表格还没准备好，请稍后重试。");
      return {
        vm, rows, key: weekKey(vm), week: pageWeekInfo().weekEnd,
        refs: rows.slice(), values: rows.map(rowSignature),
      };
    }

    function assertSamePage(snapshot) {
      const vm = findTimesheetVm();
      const table = vm.$data.tableData;
      if (vm !== snapshot.vm || weekKey(vm) !== snapshot.key || table !== snapshot.rows ||
          table.length !== snapshot.refs.length ||
          table.some((row, index) => row !== snapshot.refs[index] || rowSignature(row) !== snapshot.values[index])) {
        throw new Error("核对期间 TIM 周次或表格已变化，请重新预览。本次未写入。");
      }
    }

    function recalcRow(row) {
      row.rowTotal = totalOfRows([row]).toFixed(1);
      row.total = null;
      return row;
    }

    function setTable(vm, rows) {
      if (vm.$set) vm.$set(vm.$data, "tableData", rows);
      else vm.$data.tableData = rows;
    }

    // No live row, summary or undo entry changes until all asynchronous work has passed.
    function commitTable(snapshot, draft, options = {}) {
      assertSamePage(snapshot);
      const { vm, rows, key, week } = snapshot;
      const next = draft.map((row, index) => ({ ...row, $index: index }));
      const expected = pageTableSignature(next);
      const previous = rows.map((row) => ({ ...row }));
      try {
        setTable(vm, next);
        if (options.keepBlank && !next.some(isBlankRow)) vm.addRow?.();
        if (pageTableSignature(vm.$data.tableData) !== expected) {
          throw new Error("TIM 未保留预期的项目或工时。");
        }
        refreshSummary();
      } catch (err) {
        setTable(vm, rows);
        try { refreshSummary(); } catch {}
        throw new Error(`应用失败，已恢复原表。${err.message || err}`);
      }
      if (options.remember !== false) {
        if (!state.weekSnapshots.has(key)) state.weekSnapshots.set(key, { week, rows: previous });
        state.undoStack.push({ key, rows: previous, after: expected });
        if (state.undoStack.length > 20) state.undoStack.shift();
      }
      return { before: previous.length, after: next.length, expected };
    }

    function undo() {
      const snapshot = capturePage();
      const index = state.undoStack.map((entry) => entry.key).lastIndexOf(snapshot.key);
      if (index < 0) throw new Error("本周还没有可撤销的修改。");
      const { rows, after } = state.undoStack[index];
      if (pageTableSignature(snapshot.rows) !== after) {
        throw new Error("应用后本周明细又有变化，撤销可能覆盖其他修改。请先核对本周全部行。");
      }
      commitTable(snapshot, rows, { remember: false });
      state.undoStack.splice(index, 1);
      return { restored: rows.length };
    }

    function forceResetWeek() {
      const snapshot = capturePage();
      const { key, week } = snapshot;
      const first = state.weekSnapshots.get(key);
      const others = [...state.weekSnapshots].filter(([id]) => id !== key).map(([, entry]) => entry.week);
      if (!first) return { noSnapshot: true, week, others };
      const noop = pageTableSignature(snapshot.rows) === pageTableSignature(first.rows);
      if (!noop) commitTable(snapshot, first.rows, { remember: false });
      state.undoStack = state.undoStack.filter((entry) => entry.key !== key);
      return { week, noop, rows: first.rows.length, others };
    }

    function appendRows(rows, snapshot = capturePage(), reuseBlanks = false) {
      const draft = snapshot.rows.slice();
      let reused = 0;
      if (reuseBlanks) {
        for (let i = 0; i < draft.length && reused < rows.length; i += 1) {
          if (isBlankRow(draft[i])) draft[i] = { ...draft[i], ...rows[reused++] };
        }
      }
      draft.push(...rows.slice(reused));
      const result = commitTable(snapshot, draft);
      return { ...result, added: rows.length, reused, appended: rows.length - reused };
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


    // A receipt belongs to one TIM sheet in one tab. A negative leg is relative to
    // its original balance. Verification must compare the confirmed result, never
    // replay that leg on a value read back from TIM.
    function receiptList(id, week) {
      const key = `bomCopilot.v1.5.receipts:${id}:${week}`;
      if (!state.receipts.has(key)) {
        const list = readSession(key);
        state.receipts.set(key, Array.isArray(list) ? list : []);
      }
      return { key, list: state.receipts.get(key) };
    }

    function rememberReceipt(id, week, before, after, debits) {
      const { key, list } = receiptList(id, week.weekEnd);
      const sig = planWeekSig(week);
      const entries = [{ sig, source: planWeekSig(week, true), before, after, debits },
        ...list.filter((entry) => entry.sig !== sig)].slice(0, 12);
      state.receipts.set(key, entries);
      writeSession(key, entries);
    }

    function rowCandidates(table, item, role) {
      const wanted = JSON.stringify(rowFields(item));
      const pool = [];
      table.forEach((row, index) => {
        if (isBlankRow(row) || JSON.stringify(rowFields(row)) !== wanted) return;
        const key = JSON.stringify([row.id ?? row.timesheetItemId ?? null, rowSignature(row)]);
        pool.push({ row, index, key });
      });
      const seen = new Map();
      for (const candidate of pool) {
        const n = seen.get(candidate.key) || 0;
        seen.set(candidate.key, n + 1);
        candidate.key = JSON.stringify([candidate.key, n]);
      }
      const chosen = item.match?.[role];
      if (chosen === "new") return { row: null };
      if (chosen) {
        const hit = pool.find((option) => option.key === chosen);
        return hit || { ambiguous: true, candidates: pool, expired: true };
      }
      if (!pool.length) return { row: null };
      const labels = role === "direct"
        ? [originalOf(item).description, targetOf(item).description] : [item.description];
      for (const label of new Set(labels.map(normDesc))) {
        const exact = pool.filter(({ row }) => normDesc(row.description) === label);
        if (exact.length === 1) return exact[0];
        if (exact.length > 1) return { ambiguous: true, candidates: exact };
      }
      // A different description can be a different job. Do not edit the only
      // remaining row just because the requested job was transferred away.
      if (pool.length === 1 && !normDesc(item.description) && role === "direct") return pool[0];
      return { ambiguous: true, candidates: pool };
    }

    function planWeekChanges(week, table, id) {
      const before = pageTableSignature(table);
      const beforeTotal = totalOfRows(table);
      const result = {
        week, before, beforeTotal, expectedTotal: beforeTotal, expected: before, projected: table,
        changes: [], descChanges: [], newEntries: [], targets: [], clearedRows: [], clearRows: 0,
        ambiguous: [], descConflicts: [], shortfalls: [], misses: [], conflicts: [], skipped: [],
        debits: false, blocked: false, noop: false,
      };
      const entries = week.items || week.entries || [];
      const sig = planWeekSig(week);
      const receipts = receiptList(id, week.weekEnd).list;
      const applied = receipts.find((entry) => entry.sig === sig);
      if (applied && before === applied.after) {
        return { ...result, noop: true, alreadyApplied: true, skipped: entries.filter((item) => item.match?.skip) };
      }
      const source = planWeekSig(week, true);
      const oldDebit = receipts.find((entry) => entry.debits && entry.source === source);
      if (oldDebit && before !== oldDebit.before) {
        return { ...result, blocked: true, error: "这批转出已应用过，当前明细与原表不同。为防止重复扣减，请核对 TIM 或先撤销上次修改。" };
      }

      // In a new tab the original balance may be unknown. If the incoming
      // amount is already present, the outgoing leg may also be reflected in
      // TIM. Require a source decision instead of silently deducting it again.
      const existingCredits = new Set();
      if (!oldDebit) {
        for (const item of entries) {
          if (item.match?.skip || !item.creditDays?.length) continue;
          const matched = rowCandidates(table, targetOf(item), "direct");
          if (!matched.row) continue;
          for (const day of item.creditDays) {
            const amount = item.netByDay[day];
            if (amount > 0 && parseNumber(matched.row[day]) === amount) existingCredits.add(amount);
          }
        }
      }

      const edits = new Map();
      const additions = new Map();
      const editFor = (row) => {
        if (!edits.has(row)) edits.set(row, { absolute: new Map(), delta: new Map(), descriptions: new Set() });
        return edits.get(row);
      };
      const conflict = (index, role, match, allowNew) => {
        const item = entries[index];
        result.ambiguous.push(item);
        result.conflicts.push({ index, item, role, allowNew, candidates: match.candidates, expired: match.expired });
      };
      const changeBy = (row, day, amount) => {
        const { delta } = editFor(row);
        delta.set(day, round1((delta.get(day) || 0) + amount));
        if (amount < 0) result.debits = true;
      };
      const setHours = (row, day, amount, item) => {
        const { absolute } = editFor(row);
        if (absolute.has(day) && absolute.get(day) !== amount) result.descConflicts.push(item);
        else absolute.set(day, amount);
      };
      const addEntry = (target, cells) => {
        const key = planKey(target);
        if (!additions.has(key)) {
          additions.set(key, {
            timeType: target.timeType, type: target.type, engCode: target.engCode,
            activity: target.activity, description: target.description || "",
            loc1: target.loc1, loc2: target.loc2, sourceIndex: target.sources?.[0] || target.sourceIndex,
            hoursByDay: Object.fromEntries(dayFields.map((day) => [day, 0])),
          });
        }
        const { hoursByDay } = additions.get(key);
        for (const [day, value] of cells) {
          if (value <= 0) continue;
          hoursByDay[day] = round1(hoursByDay[day] + value);
        }
      };

      entries.forEach((item, index) => {
        if (item.match?.skip) { result.skipped.push(item); return; }
        const absolute = week.mode === "absolute";
        const base = originalOf(item);
        const target = targetOf(item);
        const values = dailyValues(item);
        const cells = dayFields.map((day, n) => [day, values[n]]).filter(([, n]) => absolute || n !== 0);
        const positive = cells.filter(([, n]) => n > 0);
        const move = JSON.stringify(rowFields(base)) !== JSON.stringify(rowFields(target));
        if (!cells.length) return;

        if (move) {
          const old = rowCandidates(table, base, "source");
          const dest = positive.length ? rowCandidates(table, target, "target") : { row: null };
          if (old.ambiguous) conflict(index, "source", old, false);
          if (dest.ambiguous) conflict(index, "target", dest, true);
          if (old.ambiguous || dest.ambiguous) return;
          if (old.row && old.row === dest.row) {
            result.error = "转出行和转入行相同，请重新选择目标。";
            return;
          }
          if (!old.row && dest.row && positive.some(([day, value]) => parseNumber(dest.row[day]) > 0 && parseNumber(dest.row[day]) !== value)) {
            result.error = "未找到原行，目标行已有不同工时，已停止覆盖。请核对本周已有明细。";
            return;
          }
          for (const [day, net] of cells) {
            if (old.row) changeBy(old.row, day, -Math.abs(net));
            if (net <= 0 || !dest.row) continue;
            if (old.row) changeBy(dest.row, day, net);
            else setHours(dest.row, day, net, item);
          }
          if (!dest.row && positive.length) addEntry(target, positive);
          if (!old.row && !positive.length) result.misses.push(item);
          return;
        }

        const match = rowCandidates(table, item, "direct");
        if (match.ambiguous) { conflict(index, "direct", match, !!positive.length); return; }
        if (!match.row) {
          if (positive.length) addEntry(target, positive);
          else result.misses.push(item);
          return;
        }
        if (!item.match?.direct && cells.some(([day, n]) => n < 0 && parseNumber(match.row[day]) >= -n && existingCredits.has(-n))) {
          conflict(index, "direct", { candidates: [match] }, false);
          result.conflicts.at(-1).confirmDebit = true;
          return;
        }
        const row = match.row;
        if ((!absolute && (positive.length || item.descriptionFrom)) || item.override?.description != null) {
          editFor(row).descriptions.add(String(target.description ?? "").trim());
        }
        for (const [day, net] of cells) {
          if (net < 0) changeBy(row, day, net);
          else setHours(row, day, net, item);
        }
      });

      const projected = [];
      for (const row of table) {
        const edit = edits.get(row);
        if (!edit) { projected.push(row); continue; }
        const next = { ...row };
        const { absolute, delta, descriptions } = edit;
        if (descriptions.size > 1) result.descConflicts.push(row);
        if (descriptions.size === 1) {
          const [to] = descriptions;
          if (normDesc(row.description) !== normDesc(to)) {
            result.descChanges.push({ row, from: row.description || "", to, engCode: row.engCode, activity: row.activity });
            next.description = to;
          }
        }
        let touched = false;
        for (const day of dayFields) {
          if (!absolute.has(day) && !delta.has(day)) continue;
          if (absolute.has(day) && delta.has(day)) result.descConflicts.push(row);
          const from = parseNumber(row[day]);
          const to = round1((absolute.get(day) ?? from) + (delta.get(day) || 0));
          if (to < 0) result.shortfalls.push({ row, day, from, delta: delta.get(day) });
          if (to > 24) result.error = `${row.engCode} ${dayLabel(day)} 超过 24 小时，请核对输入。`;
          if (to < 0 || Math.abs(from - to) < 0.05) continue;
          next[day] = to ? to.toFixed(1) : "";
          touched = true;
          result.changes.push({ row, day, from, to, engCode: row.engCode, activity: row.activity });
        }
        if (touched && totalOfRows([next]) === 0) result.clearedRows.push(row);
        else {
          projected.push(touched ? recalcRow(next) : next);
          if ((absolute.size || [...delta.values()].some((n) => n > 0)) && rowSignature(next) !== rowSignature(row)) {
            result.targets.push(asEntry(next, projected.length - 1));
          }
        }
      }
      result.newEntries = [...additions.values()];
      result.clearRows = result.clearedRows.length;
      result.projected = [...projected, ...result.newEntries];
      result.expected = pageTableSignature(result.projected);
      result.expectedTotal = totalOfRows(result.projected);
      if (result.conflicts.some((c) => c.confirmDebit)) result.error = "已有相同小时数的转入记录。请确认原行仍需扣减，或跳过已处理的转出。";
      else if (result.conflicts.length) result.error = `有 ${result.conflicts.length} 项无法确定对应行，请选择原行、明确新增或跳过。`;
      else if (result.shortfalls.length) {
        const { row, day, from, delta } = result.shortfalls[0];
        result.error = `${row.engCode} ${dayLabel(day)} 只有 ${from} 小时，不能转出 ${-delta} 小时。请先核对原表。`;
      } else if (result.descConflicts.length) result.error = "同一行有多个不同的目标值，请核对重复的项目和描述。";
      result.blocked = !!result.error;
      result.noop = !result.blocked && result.expected === before;
      result.signature = JSON.stringify([String(id), sig, before, result.expected]);
      return result;
    }


    async function previewOrApplyPlan(plan, week, options = {}, status) {
      const preflight = !!options.preflight;
      const vm = findTimesheetVm();
      const page = pageWeekInfo();
      if (!preflight && (!page.weekEnd || !week.weekEnd || week.weekEnd !== page.weekEnd)) {
        throw new Error(`当前页面是 ${weekLabel(page.weekEnd)}，这组数据属于 ${weekLabel(week.weekEnd)}。请先在 TIM 打开对应周。`);
      }
      const snapshot = capturePage(vm);
      const id = options.id ?? vm.$data.timesheetId ?? "";
      const table = preflight && Array.isArray(options.table) ? options.table : snapshot.rows;
      const diff = planWeekChanges(week, table, id);
      if (preflight || diff.blocked || diff.noop) return { ...diff, preflight };
      if (options.confirm !== diff.signature) return { ...diff, needConfirm: true };

      const signature = planWeekSig(week);
      const targets = [...diff.newEntries, ...diff.targets];
      const built = targets.length
        ? await validateAndBuild(targets, status)
        : { rows: [], warnings: [] };
      assertSamePage(snapshot);
      if (signature !== planWeekSig(week) || (options.isCurrent && !options.isCurrent())) {
        throw new Error("核对期间输入或选项已变化，原表未修改。请重新确认。");
      }
      const kept = diff.projected.slice(0, diff.projected.length - diff.newEntries.length);
      const draft = [...kept, ...built.rows.slice(0, diff.newEntries.length)];
      if (pageTableSignature(draft) !== diff.expected) {
        throw new Error("目标行与预览不一致，原表未修改。请核对项目、类型、地点与小时。");
      }
      commitTable(snapshot, draft, { keepBlank: !!diff.clearRows });
      rememberReceipt(id, week, diff.before, diff.expected, diff.debits);
      return {
        ...diff, applied: true,
        changes: diff.changes.length, descChanged: diff.descChanges.length,
        descConflicts: 0, ambiguous: 0, shortfalls: 0,
        added: diff.newEntries.length, cleared: diff.clearRows, misses: diff.misses.length,
        warnings: built.warnings, changeCells: diff.changes, descChangeCells: diff.descChanges,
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
      state.cache.engLists.clear();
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
      if (typeof rule.test === "function") return rule.global || rule.sticky ? new RegExp(rule.source, rule.flags.replace(/[gy]/g, "")) : rule;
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
      const entries = Array.isArray(text) ? text : parseExcel(text);
      if (!entries.length) throw new Error("请先粘贴 Excel 工时。");
      const errors = [];
      const warnings = [];
      const built = [];
      const lookupCache = new Map();
      const descRule = descriptionMatcher();
      const needOtEvidence = featureFlag("ts:timesheet:otApprovalEvidence");
      const needOtNotes = featureFlag("ts:timeSheet:timesheetOtNotes");
      for (const [index, entry] of entries.entries()) {
        if (status) status(`正在核对第 ${index + 1}/${entries.length} 行…`);
        if (!currentTimeTypes().some((item) => item.value === entry.timeType)) errors.push(`第 ${entry.sourceIndex || index + 1} 行 · 无效工时类型 ${entry.timeType}`);
        if (!["C", "P", "N"].includes(entry.type)) errors.push(`第 ${entry.sourceIndex || index + 1} 行 · 无效项目类型 ${entry.type}`);
        if (!entry.engCode) errors.push(`第 ${entry.sourceIndex || index + 1} 行 · 缺少 EngCode`);
        if (!entry.activity) errors.push(`第 ${entry.sourceIndex || index + 1} 行 · 缺少 Activity`);
        if (!entry.loc1) errors.push(`第 ${entry.sourceIndex || index + 1} 行 · 缺少 Loc1`);
        if (!entry.loc2) errors.push(`第 ${entry.sourceIndex || index + 1} 行 · 缺少 Loc2`);
        if (entry.legacyTimeType) warnings.push(`第 ${entry.sourceIndex || index + 1} 行 · Time Type 02 已停用，已自动按 03（Over Time/Other Time）填入。`);
        if (descRule && entry.description && !descRule.test(entry.description)) {
          warnings.push(`第 ${entry.sourceIndex || index + 1} 行 · 描述含 TIM 不允许的特殊字符，保存时可能报错。`);
        }
        if (!Object.values(entry.hoursByDay).some((value) => parseNumber(value))) errors.push(`第 ${entry.sourceIndex || index + 1} 行没有工时，请补齐或删除该行。`);
        dayFields.forEach((day) => {
          const hours = parseNumber(entry.hoursByDay[day]);
          if (hours < 0 || hours > 24) errors.push(`第 ${entry.sourceIndex} 行 ${day} 工时须在 0 至 24 之间。`);
        });
        if (errors.length) continue;
        const engList = await getEngList(entry.type);
        if (!engList.some((item) => String(item.engCode) === String(entry.engCode))) {
          errors.push(`第 ${entry.sourceIndex || index + 1} 行 · 项目 ${entry.engCode} 不在 ${entry.type} 类型的项目清单里`);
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
          errors.push(`第 ${entry.sourceIndex || index + 1} 行 · 项目 ${entry.type}/${entry.engCode} 不支持活动 ${entry.activity}，请选择有效活动`);
          continue;
        }
        const locations = await getLocations(entry.loc1);
        const location = locations.find((item) => String(item.workLocationCode) === String(entry.loc2) || String(item.workLocationValue) === String(entry.loc2) || String(item.workLocationName) === String(entry.loc2));
        if (!location) {
          errors.push(`第 ${entry.sourceIndex || index + 1} 行 · 地点 ${entry.loc2} 不属于 ${entry.loc1}`);
          continue;
        }
        if (entry.type === "P" && lookup.engType && lookup.engType !== "P") {
          warnings.push(`第 ${entry.sourceIndex || index + 1} 行 · requested P/${entry.engCode}, lookup returned engType ${lookup.engType}; using requested Type P.`);
        }
        if (entry.timeType !== "01") {
          warnings.push(`第 ${entry.sourceIndex || index + 1} 行 · Time Type ${entry.timeType} 属于加班/其他工时，请确认审批人和说明；工具不填写审批字段。`);
          if (needOtEvidence || needOtNotes) warnings.push(`第 ${entry.sourceIndex || index + 1} 行 · 当前站点要求加班审批证据/说明（${[needOtEvidence ? "otApprovalEvidence" : "", needOtNotes ? "timesheetOtNotes" : ""].filter(Boolean).join("、")}），保存前请人工补齐。`);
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


    function appendSelection(table, entries, duplicatesAllowed = new Set()) {
      const additions = [], duplicates = [];
      const known = table.filter((row) => !isBlankRow(row));
      entries.forEach((row, index) => {
        const values = dailyValues(row);
        const exact = known.some((r) => rowSignature(r) === rowSignature(row));
        const key = JSON.stringify(rowFields(row));
        const overlap = exact || known.some((r) => JSON.stringify(rowFields(r)) === key && dailyValues(r).some((v, i) => v && values[i]));
        if (overlap) duplicates.push({ row, index, exact });
        if (!overlap || duplicatesAllowed.has(index)) {
          known.push(row);
          additions.push(row);
        }
      });
      return { additions, duplicates };
    }


    function asEntry(row, index) {
      const [timeType, type, engCode, activity, loc1, loc2] = rowFields(row);
      return {
        sourceIndex: index + 1, timeType: normalizeTimeType(timeType), type, engCode, activity, loc1, loc2,
        legacyTimeType: String(row.timeType) === "02", description: row.description || "",
        hoursByDay: Object.fromEntries(dayFields.map((day) => [day, parseNumber(row[day])])),
      };
    }

    async function fetchWeekRows(id) {
      if (!id) throw new Error("未读到 TIM 工时表编号。");
      const data = await apiJson("/@gw/admin-api/timesheet/info/item/get-info", {
        method: "POST", body: { timesheetId: id, gpn: null, weekEnd: null },
      });
      if (!Array.isArray(data?.itemList)) throw new Error("TIM 未返回工时明细，无法核对。");
      return data.itemList.filter((item) => item && !isBlankRow(item));
    }

    async function lastWeekEntries(snapshot) {
      const upId = snapshot.vm.$data.upTimesheetId;
      if (!upId) throw new Error("没有读到上一周的工时表。");
      const source = await fetchWeekRows(upId);
      assertSamePage(snapshot);
      if (!source.length) throw new Error("上周工时表里没有可复制的行。");
      return { upId, entries: source.map(asEntry) };
    }

    async function rollforwardFromLastWeek(options = {}) {
      const snapshot = capturePage();
      const { upId, entries } = await lastWeekEntries(snapshot);
      const existing = snapshot.rows.filter((row) => !isBlankRow(row)).length;
      if (!options.force) return { needConfirm: true, existing, source: entries.length, upId, entries };
      const selected = entries.filter((entry, index) => options.selected ? options.selected.includes(index) : entry.timeType === "01");
      if (!selected.length) throw new Error("请明确选择要沿用的行。");
      const { additions } = appendSelection(snapshot.rows, selected);
      if (!additions.length) return { noop: true, added: 0, skipped: selected.length };
      const built = await validateAndBuild(additions);
      return { ...appendRows(built.rows, snapshot, true), warnings: built.warnings, source: selected.length, upId };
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
      // Mirror the paste parser: one decimal place, signed only for ledger rows.
      const hoursValidation = (range, start, signed) => {
        const bounds = signed ? "-24 至 24" : "0 至 24";
        const formula = `AND(ISNUMBER(${start}),ABS(${start})<=24,ROUND(${start},1)=${start}${signed ? "" : "," + start + ">=0"})`;
        return `<dataValidation type="custom" allowBlank="1" showInputMessage="1" showErrorMessage="1" errorStyle="stop" promptTitle="工时" prompt="请输入 ${bounds} 小时，最多一位小数" errorTitle="请检查小时数" error="输入 ${bounds} 的数字，最多一位小数。例如 7.5" sqref="${range}"><formula1>${xlsxEsc(formula)}</formula1></dataValidation>`;
      };
      const validations = [hoursValidation(`H2:N${maxRows}`, "H2", false)];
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
        "Timesheet 每行一项，按周六至周五填入 0 至 24 小时。用小数表示小时，最多一位小数，例如 7.5。",
        "宽表流水每行一笔。TransactionDate 用 YYYY-MM-DD 格式。周结束日期可留空，填写时请用对应周五。",
        "转出填负数，转入填正数，也可以用 AmendStatusDesc 指明 Transfer Out 或 Transfer In。地点不同请分别填写 Loc1 和 Loc2。",
        "复制含表头的区域，在助手中按 Ctrl+V。检查每日合计、工时类型和地点。重复的记录默认跳过。",
        "多周修订会进入批量模式。选择对应行并核对本周变动，再开始处理。加班或其他工时请在 TIM 补齐审批信息。",
        "每周都要在 TIM 手动保存。助手核对通过后才会前往下一周，提交也请在 TIM 完成。",
      ];
      const explainRows = explainLines.map((text, index) => `<row r="${index + 1}">${inline(`A${index + 1}`, text)}</row>`).join("");
      const sheet3 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="1" width="110" customWidth="1"/></cols><sheetData>${explainRows}</sheetData></worksheet>`;
      const wideHeader = ["Time Type", "Type", "EngCode", "Activity", "Description", "TransactionDate", "ChargeHours", "TransactionCycleDate", "Loc1", "Loc2", "AmendStatusDesc"];
      const wideRows = [`<row r="1">${wideHeader.map((text, index) => inline(`${xlsxCol(index)}1`, text)).join("")}</row>`];
      const wideMax = 301;
      for (let r = 2; r <= wideMax; r += 1) wideRows.push(`<row r="${r}"></row>`);
      const wideValidations = [hoursValidation(`G2:G${wideMax}`, "G2", true)];
      const addWideValidation = (sqref, formula) => wideValidations.push(`<dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1" errorStyle="warning" errorTitle="下拉里没有？" error="下拉选项是下载当天的清单。可以直接手动输入，粘贴回面板时会按 TIM 实时清单核对并纠正。" sqref="${sqref}"><formula1>${xlsxEsc(formula)}</formula1></dataValidation>`);
      addWideValidation(`A2:A${wideMax}`, "TTList");
      addWideValidation(`B2:B${wideMax}`, "TypeList");
      if (data.engByType.P.length || data.engByType.C.length || data.engByType.N.length) addWideValidation(`C2:C${wideMax}`, 'INDIRECT("ENG_"&$B2)');
      addWideValidation(`I2:I${wideMax}`, "LOC1List");
      if (data.locations.length) addWideValidation(`J2:J${wideMax}`, 'INDIRECT("LOC_"&$I2)');
      addWideValidation(`K2:K${wideMax}`, '"Original,Transfer In,Transfer Out"');
      const sheet4 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="5" max="5" width="46" customWidth="1"/><col min="6" max="11" width="21" customWidth="1"/></cols><sheetData>${wideRows.join("")}</sheetData><dataValidations count="${wideValidations.length}">${wideValidations.join("")}</dataValidations></worksheet>`;
      const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Timesheet" sheetId="1" r:id="rId1"/><sheet name="宽表流水" sheetId="4" r:id="rId5"/><sheet name="Lists" sheetId="2" state="hidden" r:id="rId2"/><sheet name="说明" sheetId="3" r:id="rId4"/></sheets><definedNames>${definedNames}</definedNames></workbook>`;
      const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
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
    // FY27 描述检查（POC）：只判断描述文本，不判断 SG 映射、工时数和人员权限。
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

    function createPanel() {
      const old = document.querySelector("#bom-smart-fill-panel");
      if (old) old.remove();
      const root = document.createElement("div");
      root.id = "bom-smart-fill-panel";
      const logoSrc = "data:image/gif;base64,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TqFK3drx5wKmWMM+Lcq1rEWgB4SKFavVrNuHA5SCXbu27du7B6lapct3LN6/A73O7cvXLmCzQJcyIMzY8OGocfcynuz4sU29gydTJmu55s+gVzWL9tuZZgEFaUOPFl25tMrImVePbu16atXYslfTrg3yM+7csnfz5nhaMvDjWTkP9whbNXLkwpdPxOz8+fPo0h36Vmu9O1bs2RUm/zXuvTz48AWbl18f9jz6n+TZs3e/fLv8++2Voy84/jf+9fR1Rt1/BH6nX3aCVVcgfgHihRZ3C/63GAIINGhWfwpG2B0DFKb1wAIKFECAdANquF6HByQAYgEFHOiabxmauBqHaR0AYgMtusjbgzHK2NeECHi4IgE61idXjz6KxWGQKQ5ZJIK3IZmkUx2qqACOAzwZXoJT8rWkkCESuV9DiUHY5YRpWcmilmMGJleXTtHYpANYstlmYFH6CCSYItp5J0HbLRbhl02G6eefBp2WWoQo3pgjohaphx+hHxoKKUYlrodmoX1eqlGg5clpI52PerpRcf6thmKlnZra1ZuCyv9GqJpEHuoqXAXEJ1qjV5Z660f2iUapk7+ShOFkKNKaZbFTHfkjk6PWyexJ8P22KrHTohSsALM6aWu2GmFIaa9igstSc3yWa65LBSyQQAIPhOjrujD9BIG69Oar77789uvvvwAHLPDABBds8MEIJ6zwwgw37PDDEEcs8cQUV7zVALVmqfHGHHfs8cca4ysQxiCXHPK3eWVssscij1RAADDHLPPMNNdsM80GGDTAzTzPbADKBBHQ89ABjHjSy0QnrbTRBBmg9M1MU+T00zgDTRHSVGdddXpTaw3zzxUJ7XXMUZeE9dhelw2A2Gir/VDXXoON0tloZy13YHBrfTdEbI//7bbLdaOdM3+B/63QAHnbvRLdgVOtX+JU791Q315bfVbjY0u+c92G5wX5052LxDjmSydat+TinW755aTrrRzidReg3eelszR660SrTbnWbO4e+eqs457167QnLftCsKMNfPDCPz140IE/6fvTx7d0e/M9q1080c97LvjyzGOftObRJzR97eyKn7Xa14+PUPJxgx+++kNrvv3QB7afe0z6Z7/y/yczyPncxzXByaR/PJOfQu6XvYIgMIEHVN5UTgcoBt6sejB5oM0UuEDODcSCNkOd9SQ4FRDWDGyb85tpSFiSAe7PhFubiQZrxsHDwdBnLhxa6FQyQ5rVMHWCM2BN/3o4sx92kH43M+L8nqbE9yHRZjtcHAtPcsPAiTCDUzQJ/J5YtJ4QUWYECKMYx0jGMpbxUDls3RWxyEWeRRFvbWziRb4ovDcOJI2N655N6Ig7O34QiWvkXxvdKJEUis+PUhwkFCfCR+7JESONJB0iR1bFpE2Sh4pc5ETwqDipRBJzlwTAFkn3yIx8snGhXJvwMHiUUxbOIpUMYSlNmcmapVKUrbtlSlzpQYtwsmeBHGItaabLUaYNMcOcmS5VSUFkJpNsmIolzGZ5KsGx6JrYzKY2s2mAZTLTa6zcSiOp2RBDru8t47xJ29CZxZeYk2re3GU7XfJO0LFzbORkSD3RV9SWdM5kn5a8Z+XUqUK3+NMn6zToPFsC0P0pFJ8EPeZDB/rPhDozbQDM6MfgYtF+Cs4AIA2pSEdK0pKaNJiB6ShXeIk9lI5MpeJ8piO1A1NPyrR+dmqoDgV6U1nStKAX7ekJc1rTqLC0eS7FJVA9KlSflrOorWyqU/UJVaMcVXhJ1WkDJypVmWW1ql7sagyputSVitVnRC1rTM8as6+q1aZs/VpaJRrUs7qVrmWRJhfnqrVwSgVjZgysYAdL2MKGMaeGFWw+LcbYxjr2sZCNrGQn66mAAAAh+QQJCAAAACwAAAAApgCqAIP////+23X+5I75+PX25bHy6tD/4Xnv7OTs3a3/9NcAAAAAAAAAAAAAAAAAAAAAAAAI/wABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkyhTqlzJsqXLlzBjypxJsybNAQkSDLDJU+aAAwgEBBCws6fRlQMICDAQoCnRo1BLDiiwtKnVoUWjauU4VenVr0+3ir14wOvXs2HHqn2YtOrZt2nXyj04VYDQt3ixzt07sOvdvHnj8h1b1i1gwIIHQ23L9LBjvYoXU/372HHiyD4LBK3M2WlWzD6VNu7M+TJolXVHk+5s+rTUyatje3adcupm2bhb0+7IGLdvyLtBpv5NXHdwinUpE/dt/DjbAqKXSwfuHHn06dObV6dLVTV26dq3C/9M/r38bPEKf143Xz588N7s47s/PTy+ferb/d7fj/94Yf4AzicXfACaZ4AABBBQwAGfuVZfgdMdiKCCDFanH4TLHZjgggM0eByBGK4mIYUdotfXeiFWNiKJJhZEXoqOGaAhiR62eCGMeM1YQAEltpgQiDgGsCKHPjIEZIp2bchjjUUa9GKKI3LIZJPcBeXdfkNWSGVER8anI4NTbpled1hOuKOWYk70ZHlZhplmQ35dWZyZS76ZUZeyRVmnnRo9iFubfPIG259mghmoR+oZxpmePR76EZ5vAeqoSH7m9WWjk4a05lmMupkpVyg21aann4Kq3KWklipoVZKqutJkSRKR6SpMOBk666245qrrrrz26uuvwAYr7LDEFmvsscgmq+yyzDbr7LPQRivttNRWa+212Gar7bbcduvtt+CGK+645JZr7rnopqvuuuy26+678MYr77z01mvvvfjmq+++/Pbr778AByzwwAQXbPDBCCes8MIMN+zwwxBHLPHEFFds8cUYZ6zxxhx37PHHIIcscpMBAQAh+QQJCAAAACwAAAAApgCqAIL/////7r/5+PH/8sz/8L327tf07+AAAAAI/wABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkyhTqlzJsqXLlzBjypxJsyZNATgF2Nw5U4CBAQEG6ORJdCXOAQQIBAg6tKjTkUeTLp0q9KlVj0eRTt3K9KpXjAIGaOXKterXsxCjKiVL1izatwizrmXL1i3cu3Ln0q3b9C5atXsDL7Xr1ypgwYgJF+YpF7HjwX0X18RZAKnex4IVS4Z5GDNmzZuNhpXquXTX0C0bm14NGrVIypZXyz7tumTn2awj18Y6+jLu3Ls/qv5NvHXwiQIqkybO3Phxh1GZS9/q/HnC29OlV7dOcHj279u5J/+P/b08ZO4KsZsHrxu9+vXlw2/2Dr++/MLv65dPev9tfv3MJUWAWELhdBx9ABInIIE5tYdaXgkGOKBYDaIn0H8RIrYghTlZOBCGGbK1YYEGethdWGOFqOGEJDroIWzLqUjWiBWaeF1vMnJFY4c2LgRiffyJVQCPPTKEIIA7llhkQzBmmKSLS95IHpAsDklklGnhuN6TWFZ05G9cdnnReL7hFuQAVioppkU+TTlbmGtm9ONecMap0ZeCnZkmlHZ6qZxndfbZUZsx0hWooLy5OSOLDfKJqJwolnnooyFFutWklL7Wm4AT7pmpSmoxeuWnKaHIoZqkulRjqqy26uqrsMaDKuustNZq66245qrrrrz26uuvwAYr7LDEFmvsscgmq+yyzDbr7LPQRivttNRWa+212Gar7bbcduvtt+CGK+645JZr7rnopqvuuuy26+678MYr77z01mvvvfjmq+++/Pbr778AByzwwAQXbPDBCCes8MIMN+zwwxBHLPHEFFds8cU9BgQAIfkECQgAAAAsAAAAAKYAqgCB////AAAAAAAAAAAACP8AAQgcSLCgwYMIEypcyLChw4cQI0qcSLGixYsYM2rcyLGjx48gQ4ocSbKkyZMoU6pcybKly5cwY8qcSbOmzZs4c+rcybOnz59AgwodSrSo0aNIkypdyrSp06dQo0qdSrWq1atYs2rdyrWr169gw4odS7as2bNo06pdy7at27dw48qdS7eu3bt48+rdy7ev37+AAwseTLiw4cOIEytezLix48eQI0ueTLmy5cuYM2vezLmz58+gQ4seTbq06dOoU6tezbq169ewY8ueTbu27du4c+vezbu379/AgwsfTry48ePIkytfzry58+fQo0ufTr269evYs2vfzr279+/gw4sPH0++vPnz6NOrX8++fcSAADs=";
      const logoHtml = logoSrc ? `<img src="${escapeHtml(logoSrc)}" alt="EY">` : "<span>EY</span>";

      root.setAttribute("role", "region");
      root.setAttribute("aria-label", "Timesheet Copilot 工时助手");
      root.innerHTML = `
        <style>
          #bom-smart-fill-panel {
            --ink:#172f36; --sub:#536870; --line:#d8e4e4; --soft:#f3f8f7; --teal:#066c63; --wash:#e3f5f0;
            --amber:#884906; --sand:#fff6e7; --red:#9d331f; --blush:#fff2ef; --pad:19px;
            position:fixed; z-index:2147483644; right:16px; bottom:16px; width:min(520px,100vw - 24px); height:min(800px,100dvh - 32px);
            display:flex; flex-direction:column; overflow:hidden; isolation:isolate; container:copilot / inline-size;
            font:13px/1.55 "Segoe UI","Microsoft YaHei UI","Microsoft YaHei",sans-serif;
            font-variant-numeric:tabular-nums; color:var(--ink); background:white; text-align:left; letter-spacing:normal;
            border:1px solid #c8d9da; border-radius:17px; box-shadow:0 12px 42px #193e4321,0 2px 5px #193e430a;
          }
          #bom-smart-fill-panel, #bom-smart-fill-panel * { box-sizing:border-box; }
          #bom-smart-fill-panel [hidden] { display:none!important; }
          #bom-smart-fill-panel button, #bom-smart-fill-panel select, #bom-smart-fill-panel textarea, #bom-smart-fill-panel input {
            font:inherit; letter-spacing:inherit; line-height:1.4; color:inherit; background:white; margin:0; padding:6px 9px;
            border:1px solid #c5d6d6; border-radius:7px; min-width:0; max-width:100%; min-height:32px; box-shadow:none;
          }
          #bom-smart-fill-panel button, #bom-smart-fill-panel summary, #bom-smart-fill-panel select, #bom-smart-fill-panel input[type=checkbox], #bom-smart-fill-panel input[type=radio] { cursor:pointer; }
          #bom-smart-fill-panel button { font-weight:600; color:var(--teal); white-space:normal; }
          #bom-smart-fill-panel a { color:var(--teal); text-decoration:underline; }
          #bom-smart-fill-panel button:hover:not(:disabled), #bom-smart-fill-panel summary:hover { background:var(--soft); color:var(--teal); }
          #bom-smart-fill-panel :is(button,input,select,textarea,summary,a):focus-visible { outline:2px solid #09887e; outline-offset:1px; }
          #bom-smart-fill-panel button:disabled { cursor:default; opacity:.55; }
          #bom-smart-fill-panel input[type=checkbox], #bom-smart-fill-panel input[type=radio] { width:16px; height:16px; padding:0; margin:0; min-height:0; accent-color:var(--teal); flex:none; }
          #bom-smart-fill-panel small, #bom-smart-fill-panel .muted { font-size:12px; color:var(--sub); font-weight:400; }
          #bom-smart-fill-panel code { font-family:Consolas,monospace; font-size:12px; }
          #bom-smart-fill-panel strong, #bom-smart-fill-panel b { font-weight:650; }
          #bom-smart-fill-panel .bar, #bom-smart-fill-panel .brand, #bom-smart-fill-panel .tools, #bom-smart-fill-panel .view-switch, #bom-smart-fill-panel .buttons, #bom-smart-fill-panel .source-line, #bom-smart-fill-panel .clipboard-choice, #bom-smart-fill-panel .ts-row-head,
          #bom-smart-fill-panel .rule, #bom-smart-fill-panel .wizard-head, #bom-smart-fill-panel .notice-row, #bom-smart-fill-panel .line, #bom-smart-fill-panel .auto-clip { display:flex; align-items:center; gap:8px; min-width:0; }
          #bom-smart-fill-panel .bar, #bom-smart-fill-panel .wizard-head { justify-content:space-between; }
          #bom-smart-fill-panel .head, #bom-smart-fill-panel .bottom { flex:none; background:white; z-index:2; }
          #bom-smart-fill-panel .head { border-bottom:1px solid var(--line); padding:13px var(--pad) 11px; touch-action:none; cursor:move; user-select:none; }
          #bom-smart-fill-panel .brand { font-size:16px; letter-spacing:-.25px; }
          #bom-smart-fill-panel .brand img, #bom-smart-fill-panel .reopen img { display:block; width:31px; height:31px; object-fit:contain; background:white; border:1px solid #e2e8e9; border-radius:7px; }
          #bom-smart-fill-panel .status-badge { flex:none; border-radius:5px; background:var(--wash); color:var(--teal); font-weight:600; font-size:12px; padding:4px 8px; }
          #bom-smart-fill-panel .status-badge.warn, #bom-smart-fill-panel .note.warn { background:var(--sand); color:var(--amber); }
          #bom-smart-fill-panel .status-badge.error, #bom-smart-fill-panel .note.error, #bom-smart-fill-panel .sys-errors, #bom-smart-fill-panel .row-error { background:var(--blush); color:var(--red); }
          #bom-smart-fill-panel .tools { position:relative; margin-left:auto; gap:1px; }
          #bom-smart-fill-panel .tools>button, #bom-smart-fill-panel .clear-link, #bom-smart-fill-panel .link, #bom-smart-fill-panel .tools-menu button { border:0; color:var(--sub); padding:5px 8px; }
          #bom-smart-fill-panel .tools>button[aria-label="更多"] { font:bold 20px/1 "Segoe UI",sans-serif; min-width:34px; }
          #bom-smart-fill-panel .tools-menu {
            position:absolute; top:38px; right:0; z-index:3; width:219px; padding:5px; border-radius:11px; box-shadow:0 8px 32px #152d3c22;
            border:1px solid var(--line); background:white; overflow:auto; max-height:calc(100dvh - 125px);
          }
          #bom-smart-fill-panel .tools-menu button, #bom-smart-fill-panel .auto-clip { width:100%; padding:9px 12px; text-align:left; color:var(--ink); cursor:pointer; }
          #bom-smart-fill-panel .tools-menu a { display:block; padding:8px 12px; }
          #bom-smart-fill-panel .auto-clip { border-block:1px solid var(--line); }
          #bom-smart-fill-panel .week-row { margin-top:8px; }
          #bom-smart-fill-panel .week-date { font-size:14px; }
          #bom-smart-fill-panel .view-switch { gap:1px; padding:3px; border-radius:8px; background:#eef3f3; }
          #bom-smart-fill-panel .view-switch button { color:var(--sub); border:none; border-radius:6px; background:transparent; min-height:27px; font-size:12px; padding:4px 9px; }
          #bom-smart-fill-panel .view-switch button[aria-pressed=true] { color:var(--teal); background:white; box-shadow:0 1px 3px #182d311a; }
          #bom-smart-fill-panel .work { display:flex; flex:1; min-height:0; overflow:hidden; }
          #bom-smart-fill-panel .main-col, #bom-smart-fill-panel .history-box { min-height:0; min-width:0; overflow:auto; overscroll-behavior:contain; padding:0 var(--pad) 17px; scrollbar-width:thin; overflow-wrap:anywhere; }
          #bom-smart-fill-panel .main-col { flex:1; }
          #bom-smart-fill-panel .history-box { width:36%; max-width:365px; padding-top:15px; border-right:1px solid var(--line); background:#f8fbfa; }
          #bom-smart-fill-panel .bottom { padding:10px var(--pad) 16px; border-top:1px solid var(--line); }
          #bom-smart-fill-panel .status { max-height:min(78px,13vh); overflow:auto; color:var(--sub); margin-bottom:8px; white-space:pre-line; overflow-wrap:anywhere; }
          #bom-smart-fill-panel .status:empty, #bom-smart-fill-panel .week-bar:empty, #bom-smart-fill-panel .queue:empty { display:none; }
          #bom-smart-fill-panel .status.ok, #bom-smart-fill-panel .ok, #bom-smart-fill-panel .teal { color:var(--teal); }
          #bom-smart-fill-panel .status.warn, #bom-smart-fill-panel .warn { color:var(--amber); }
          #bom-smart-fill-panel .status.error, #bom-smart-fill-panel .error { color:var(--red); }
          #bom-smart-fill-panel .fill-button, #bom-smart-fill-panel .alternate { padding:10px 14px; font-size:14px; border-radius:9px; min-height:44px; }
          #bom-smart-fill-panel .fill-button { flex:1; color:white; background:var(--teal); border-color:var(--teal); }
          #bom-smart-fill-panel .fill-button:hover:not(:disabled) { background:#035850; color:white; }
          #bom-smart-fill-panel .fill-button:disabled { background:#eef3f3; border-color:#e1eaea; color:#5d7175; opacity:1; }
          #bom-smart-fill-panel .grip { position:absolute; right:3px; bottom:3px; width:14px; height:14px; z-index:3; cursor:nwse-resize; touch-action:none;
            background:linear-gradient(135deg,transparent 43%,#b4c6c6 44% 50%,transparent 51% 60%,#b4c6c6 61% 67%,transparent 68%); }
          #bom-smart-fill-panel .paste-zone { width:100%; min-height:151px; margin:20px 0 12px; border:1px dashed #8abcb4; background:#f5fbf9; font-size:16px; }
          #bom-smart-fill-panel .paste-zone small, #bom-smart-fill-panel .start-options small { display:block; margin-top:5px; }
          #bom-smart-fill-panel .paste-zone kbd { padding:2px 5px; border:1px solid #aecdc7; border-radius:4px; background:white; font:12px "Segoe UI"; }
          #bom-smart-fill-panel .start-options { display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-bottom:20px; }
          #bom-smart-fill-panel .start-options button { min-height:82px; text-align:left; padding:10px 14px; color:var(--ink); font-size:14px; }
          #bom-smart-fill-panel .compact .paste-zone { background:white; color:var(--sub); font-size:12px; font-weight:500; min-height:28px; margin:0; padding:0; border:none; text-align:left; }
          #bom-smart-fill-panel .compact .source-line { margin-top:6px; }
          #bom-smart-fill-panel .clear-link { flex:none; color:var(--teal); font-size:12px; }
          #bom-smart-fill-panel .week-bar { display:flex; flex-wrap:wrap; align-items:center; gap:5px; margin:5px 0 10px; }
          #bom-smart-fill-panel .week-bar button { font-size:12px; padding:4px 8px; }
          #bom-smart-fill-panel button.current { background:var(--wash); border-color:#81b7af; }
          #bom-smart-fill-panel .totals { display:flex; justify-content:space-between; align-items:center; margin:10px 0 13px; gap:10px; }
          #bom-smart-fill-panel .totals .value { color:var(--teal); font-size:34px; line-height:1.15; letter-spacing:-.7px; margin-top:3px; font-weight:680; }
          #bom-smart-fill-panel .totals .unit { color:var(--teal); font-size:15px; font-weight:600; margin-left:5px; }
          #bom-smart-fill-panel .impact { text-align:right; line-height:1.8; }
          #bom-smart-fill-panel .sheet { width:100%; table-layout:fixed; border-radius:9px; border:1px solid #d4e1e1; border-spacing:0; border-collapse:separate; overflow:hidden; font-size:13px; color:var(--ink); background:white; }
          #bom-smart-fill-panel .sheet th, #bom-smart-fill-panel .sheet td { text-align:center; padding:10px 0; vertical-align:middle; line-height:1.4; font-weight:500; border:0; white-space:nowrap; }
          #bom-smart-fill-panel .sheet tr>*:first-child { text-align:left; padding-left:10px; width:24%; white-space:normal; }
          #bom-smart-fill-panel .sheet tr>*:last-child { font-weight:700; width:10%; }
          #bom-smart-fill-panel .sheet thead th { font-size:12px; font-weight:500; padding:8px 0; color:var(--sub); background:#f3f7f6; }
          #bom-smart-fill-panel .sheet thead small { display:block; font-size:11px; }
          #bom-smart-fill-panel .sheet tbody tr>*, #bom-smart-fill-panel .sheet tfoot th, #bom-smart-fill-panel .sheet tfoot td { border-top:1px solid #dfe9e8; }
          #bom-smart-fill-panel .sheet tbody th { padding-right:5px; }
          #bom-smart-fill-panel .sheet th strong { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; }
          #bom-smart-fill-panel .sheet th code { font-size:11px; color:var(--sub); display:block; margin-top:2px; }
          #bom-smart-fill-panel .sheet td.blank { color:#879b9e; }
          #bom-smart-fill-panel .sheet tfoot :is(td,th) { color:#04594f; background:#ebf7f2; font-weight:700; padding-block:11px; }
          #bom-smart-fill-panel .sheet .changed { color:#05675d; font-weight:700; background:#e8f6f2; }
          #bom-smart-fill-panel .sheet .less { color:var(--amber); background:var(--sand); }
          #bom-smart-fill-panel .sheet+details { margin-top:12px; }
          #bom-smart-fill-panel .desc-bar.active summary span { color:var(--teal); font-weight:600; }
          #bom-smart-fill-panel .note, #bom-smart-fill-panel .eng-batch, #bom-smart-fill-panel .sys-errors, #bom-smart-fill-panel .clipboard-choice, #bom-smart-fill-panel .field-check { margin:12px 0; padding:10px 12px; background:var(--soft); border-radius:8px; }
          #bom-smart-fill-panel .note>strong { display:block; margin-bottom:2px; }
          #bom-smart-fill-panel details { border-top:1px solid var(--line); }
          #bom-smart-fill-panel summary { line-height:1.45; font-weight:600; padding:12px 0; color:var(--ink); }
          #bom-smart-fill-panel summary span { margin-left:6px; color:var(--sub); font-size:12px; font-weight:500; }
          #bom-smart-fill-panel details[open] { padding-bottom:10px; }
          #bom-smart-fill-panel .detail, #bom-smart-fill-panel .target-item, #bom-smart-fill-panel .ts-row, #bom-smart-fill-panel .field-issue, #bom-smart-fill-panel .poc-issue { margin-bottom:8px; border-bottom:1px solid var(--line); padding:7px 0 11px; }
          #bom-smart-fill-panel .detail:last-child, #bom-smart-fill-panel .target-item:last-child, #bom-smart-fill-panel .ts-row:last-child, #bom-smart-fill-panel .field-issue:last-child, #bom-smart-fill-panel .poc-issue:last-child { border-bottom:0; }
          #bom-smart-fill-panel .line { gap:9px; padding:6px 0; cursor:pointer; }
          #bom-smart-fill-panel .line>span:first-of-type, #bom-smart-fill-panel .grow, #bom-smart-fill-panel .notice-text, #bom-smart-fill-panel .clipboard-choice span { flex:1; min-width:0; }
          #bom-smart-fill-panel .line small { display:block; }
          #bom-smart-fill-panel .line strong { flex:none; }
          #bom-smart-fill-panel .rule input { flex:1; width:20%; }
          #bom-smart-fill-panel .uniform .desc-from { display:none; }
          #bom-smart-fill-panel .conflict { border:1px solid #e9cb9b; margin:10px 0; padding:10px 12px; border-radius:9px; min-width:0; }
          #bom-smart-fill-panel .conflict legend { font-weight:600; color:var(--amber); max-width:100%; }
          #bom-smart-fill-panel .conflict label, #bom-smart-fill-panel .copy-line { padding:8px 0; }
          #bom-smart-fill-panel .conflict label+label, #bom-smart-fill-panel .copy-line+.copy-line { border-top:1px solid var(--line); }
          #bom-smart-fill-panel .ts-row-head { margin-bottom:10px; }
          #bom-smart-fill-panel .ts-row-total { color:var(--teal); font-weight:700; font-size:16px; }
          #bom-smart-fill-panel .ts-row-state { flex:1; color:var(--sub); font-size:12px; }
          #bom-smart-fill-panel .row-error { padding:10px; border-radius:8px; }
          #bom-smart-fill-panel .ts-grid { display:grid; grid-template-columns:1fr 1fr; gap:7px 10px; margin-top:9px; }
          #bom-smart-fill-panel .ts-grid .wide { grid-column:1/-1; }
          #bom-smart-fill-panel .ts-grid label, #bom-smart-fill-panel .ts-days label { min-width:0; color:var(--sub); font-size:12px; display:block; }
          #bom-smart-fill-panel .ts-grid :is(input,select), #bom-smart-fill-panel .ts-days input, #bom-smart-fill-panel .eng-batch textarea, #bom-smart-fill-panel .field-issue select, #bom-smart-fill-panel .hist-nav select { width:100%; color:var(--ink); margin-top:3px; font-size:13px; }
          #bom-smart-fill-panel .ts-days { display:grid; grid-template-columns:repeat(7,1fr); gap:5px; margin:9px 0 2px; }
          #bom-smart-fill-panel .ts-days label, #bom-smart-fill-panel .ts-days input { text-align:center; padding-inline:0; }
          #bom-smart-fill-panel .row-deleted .ts-grid, #bom-smart-fill-panel .row-deleted .ts-days { display:none; }
          #bom-smart-fill-panel .eng-batch-status, #bom-smart-fill-panel .sys-error-actions, #bom-smart-fill-panel .hist-nav .bar, #bom-smart-fill-panel .queue { margin:10px 0; }
          #bom-smart-fill-panel .eng-batch textarea { resize:vertical; }
          #bom-smart-fill-panel .sys-error-meta { color:var(--sub); font-size:12px; }
          #bom-smart-fill-panel .wizard-chip { display:block; width:100%; margin:8px 0; text-align:left; padding:10px; font-weight:500; color:var(--ink); }
          #bom-smart-fill-panel .wizard-chip.saved { color:#086354; }
          #bom-smart-fill-panel .wizard-pre { display:block; padding-top:3px; font-size:12px; }
          #bom-smart-fill-panel [data-autorun] { margin:6px 0; width:100%; }
          #bom-smart-fill-panel .hist-nav { padding-top:12px; border-top:1px solid var(--line); }
          #bom-smart-fill-panel .notice-row { padding:10px 0; }
          #bom-smart-fill-panel .tutorial { position:absolute; inset:0; padding:14px; background:#14383e3d; z-index:5; display:grid; place-items:center; }
          #bom-smart-fill-panel .tutorial-card { background:white; border-radius:12px; padding:18px; max-height:100%; overflow:auto; min-height:0; }
          #bom-smart-fill-panel .tutorial-card p { margin:12px 0 0; line-height:1.75; }
          #bom-smart-fill-panel .reopen { display:none; }
          #bom-smart-fill-panel.folded { inset:auto 12px 12px auto!important; width:auto!important; height:auto!important; border-radius:12px; }
          #bom-smart-fill-panel.folded>:not(.reopen) { display:none!important; }
          #bom-smart-fill-panel.folded .reopen { display:flex; gap:7px; align-items:center; padding:7px 11px; border:0; }
          #bom-smart-fill-panel.folded { container-type:normal; }
          @container copilot (max-width:760px) {
            #bom-smart-fill-panel.two-col .work { display:block; overflow:auto; }
            #bom-smart-fill-panel.two-col .history-box { width:100%; max-width:none; border:0; border-bottom:1px solid var(--line); }
            #bom-smart-fill-panel.two-col .main-col, #bom-smart-fill-panel.two-col .history-box { overflow:visible; }
          }
          @container copilot (max-width:469px) {
            #bom-smart-fill-panel :is(.head,.main-col,.bottom) { --pad:12px; }
            #bom-smart-fill-panel .brand strong { font-size:14px; }
            #bom-smart-fill-panel .tools>button { padding-inline:5px; font-size:12px; }
            #bom-smart-fill-panel .week-date { font-size:12px; }
            #bom-smart-fill-panel .sheet { font-size:12px; }
            #bom-smart-fill-panel .sheet tr>*:first-child { padding-left:5px; width:22%; }
            #bom-smart-fill-panel .sheet code { overflow-wrap:anywhere; }
            #bom-smart-fill-panel .view-switch button { padding-inline:5px; }
            #bom-smart-fill-panel .bar { gap:4px; }
          }
          @container copilot (max-width:385px) {
            #bom-smart-fill-panel .brand img { display:none; }
            #bom-smart-fill-panel .brand strong { max-width:78px; line-height:1.15; }
            #bom-smart-fill-panel .week-row, #bom-smart-fill-panel .rule { flex-wrap:wrap; }
            #bom-smart-fill-panel .sheet, #bom-smart-fill-panel .sheet thead th { font-size:11px; }
            #bom-smart-fill-panel .ts-days { gap:3px; }
            #bom-smart-fill-panel .buttons button { padding-inline:6px; font-size:13px; }
          }
          @media (max-height:650px) {
            #bom-smart-fill-panel .head { padding-block:8px; }
            #bom-smart-fill-panel .week-row { margin-top:3px; }
            #bom-smart-fill-panel .bottom { padding-block:7px 11px; }
            #bom-smart-fill-panel .sheet tbody :is(td,th) { padding-block:7px; }
            #bom-smart-fill-panel .totals { margin:5px 0 8px; }
            #bom-smart-fill-panel .totals .value { font-size:28px; }
          }
          @media (prefers-reduced-motion:reduce) { #bom-smart-fill-panel .brand img, #bom-smart-fill-panel .reopen img { display:none; } }

        </style>
        <button class="reopen" data-action="expand" type="button" aria-label="展开工时助手">${logoHtml}<span>工时助手</span></button>
        <div class="head">
          <div class="bar">
            <div class="brand" title="Timesheet Copilot ${APP_VERSION}">${logoHtml}<strong>Timesheet Copilot</strong></div>
            <span class="status-badge">读取中</span>
            <div class="tools">
              <button type="button" data-action="undo" title="撤销本周上次修改" disabled>撤销</button>
              <button type="button" data-action="more" aria-label="更多" aria-expanded="false" title="更多工具">···</button>
              <button type="button" data-action="fold" title="收起侧栏，返回 TIM">收起</button>
              <div class="tools-menu" hidden>
                <button type="button" data-menu-action="history">批量修改工时 / 切换周</button>
                <button type="button" data-menu-action="template">下载 Excel 模板</button>
                <button type="button" data-menu-action="engBatch">批量加项目</button>
                <button type="button" data-menu-action="reset">恢复本周初始数据</button>
                <label class="auto-clip"><input type="checkbox" data-action="autoClip">自动识别剪贴板</label>
                <button type="button" data-menu-action="tutorial">使用教程</button>
                <button type="button" data-menu-action="update">检查更新 <small>${APP_VERSION}</small></button>
                <a href="https://teams.microsoft.com/l/chat/0/0?users=Yu.Xuan.Mao@cn.ey.com" target="_blank" rel="noopener noreferrer">联系开发者</a>
              </div>
            </div>
          </div>
          <div class="bar week-row">
            <strong class="week-date">等待 TIM 工时表</strong>
            <div class="view-switch" role="group" aria-label="切换工时视图">
              <button type="button" data-view="plan">填报预览</button>
              <button type="button" data-view="rows">本周全部行</button>
            </div>
          </div>
        </div>
        <div class="work">
          <aside class="history-box" aria-label="批量修改工时" hidden>
            <div class="bar"><strong>批量修改工时</strong><button type="button" data-action="history">退出批量</button></div>
            <div class="queue"></div>
            <div class="hist-nav">
              <label for="cp-week-pick">TIM 历史周</label>
              <select id="cp-week-pick" aria-label="选择历史周"></select>
              <div class="bar"><button type="button" data-action="histHome">回到本周</button><button type="button" data-action="histJump">跳到这一周</button></div>
            </div>
          </aside>
          <div class="main-col">
            <div class="notice-bar" hidden></div>
            <div class="eng-batch" hidden>
              <div class="bar"><strong>批量加项目</strong><button type="button" data-action="engBatch">关闭</button></div>
              <textarea class="eng-batch-input" rows="3" aria-label="待加入的项目编号" placeholder="每行一个项目编号，也可用空格或逗号分隔"></textarea>
              <div class="eng-batch-status" role="status"></div>
              <div class="bar"><button type="button" data-action="engClear">清空编号</button><button type="button" data-action="engAdd">加入项目清单</button></div>
            </div>
            <div class="sys-errors" hidden></div>
            <div class="clipboard-choice" hidden><span>检测到新的 Excel 数据</span>
              <button type="button" data-action="keep">保留当前</button><button type="button" data-action="replace">替换预览</button>
            </div>
            <div class="import-box">
              <div class="source-line">
                <button type="button" class="paste-zone" data-action="paste"></button>
                <button type="button" class="clear-link" data-action="clear">清空</button>
              </div>
              <div class="start-options">
                <button type="button" data-action="rollforward"><strong>沿用上周</strong><small>先勾选要复制的行</small></button>
                <button type="button" data-action="template"><strong>下载 Excel 模板</strong><small>含当前项目和活动清单</small></button>
              </div>
              <div class="week-bar"></div>
              <div class="field-check" hidden></div>
            </div>
            <div class="preview"></div>
            <details class="desc-bar" hidden>
              <summary>按通知改描述 <span class="desc-bar-scope"></span></summary>
              <div class="rule">
                <select class="desc-mode" aria-label="描述修改方式"><option value="replace">查找替换</option><option value="uniform">统一改成</option></select>
                <input type="text" class="desc-from" placeholder="查找原文字" aria-label="原文字">
                <input type="text" class="desc-to" placeholder="替换为" aria-label="新描述">
                <button type="button" data-action="clearRule">清除</button>
              </div>
            </details>
            <div class="poc-check"></div>
          </div>
        </div>
        <div class="bottom">
          <div class="status" role="status" aria-live="polite"></div>
          <div class="buttons"><button class="alternate" type="button" hidden></button><button type="button" class="fill-button" data-action="fill" disabled>等待工时数据</button></div>
        </div>
        <div class="grip" title="拖动调整大小" aria-hidden="true"></div>
        <div class="tutorial" hidden>
          <div class="tutorial-card" role="dialog" aria-label="使用教程">
            <div class="bar"><strong>填写工时 · ${APP_VERSION}</strong><button type="button" data-action="tutorialClose">关闭</button></div>
            <p><b>填写本周</b>　复制 Excel 的周表或带日期的流水，按 Ctrl+V。核对周次、每日小时和预计合计。与本周一致的行默认跳过。</p>
            <p><b>修订历史</b>　流水表需含 EngCode、Activity、TransactionDate、ChargeHours。按周选择项目，可换工时类型、活动或描述。多行匹配时先选对应行。</p>
            <p><b>处理多周</b>　在「更多」里打开批量修改工时，先逐周核对。开始后面板会切到对应周并填入无冲突的修改，遇到需你选择的行会暂停。</p>
            <p><b>沿用上周</b>　只勾选需要的行。加班或其他工时请在 TIM 补齐审批信息和说明。</p>
            <p><b>保存与核对</b>　先在 TIM 点击保存。助手每 6 秒读回明细，核对通过后批量模式才会前往下一周。长时间未读到可手动核对。提交也需你在 TIM 完成。</p>
            <p><b>修正与撤销</b>　在「本周全部行」里修改或删除。撤销和恢复只影响当前页面草稿，刷新后不保留撤销记录。</p>
          </div>
        </div>`;
      document.body.appendChild(root);
      const $ = (sel) => root.querySelector(sel);
      let inputText = "";
      const fieldCheck = $(".field-check");
      const viewSwitch = $(".view-switch");
      const sysErrorsEl = $(".sys-errors");
      const noticeBar = $(".notice-bar");
      const toolsMenu = $(".tools-menu");
      const tutorial = $(".tutorial");
      const mainCol = $(".main-col");
      const historyBox = $(".history-box");
      const queueEl = $(".queue");
      const weekPickEl = $("#cp-week-pick");
      const alternate = $(".alternate");
      const poc = $(".poc-check");
      const esc = escapeHtml;

      const pasteZone = root.querySelector(".paste-zone");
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

      const prefix = "bomCopilot.v1.5.";
      const events = new AbortController();
      const listen = (node, event, callback, capture = false) => node.addEventListener(event, callback, { capture, signal: events.signal });
      const rowEdits = new Map();
      const rowDeletes = new Set();
      const expandedTargets = new Set();
      const openDetails = new Set();
      const seenLookups = new Set();
      const duplicateChoices = new Set();
      const rowLookupState = { loading: new Set(), failed: new Set(), lastEngLoad: 0 };
      let viewMode = "plan";
      let plan = null;
      let focusWeek = "";
      let current = null;
      let editBaseline = null;
      let carry = null;
      let revision = 0;
      let importId = 0;
      let inputError = "";
      let fields = null;
      let fixes = [];
      let fieldBusy = false;
      let busy = false;
      let checking = false;
      let confirmation = "";
      let errorHookOriginals = null;
      let action = null;
      let pendingEngSignature = "";
      let pendingPaste = "";
      let lastClipboardText = "";
      let clipBusy = false;
      let weekPickSig = "";
      let run = null;
      let batch = null;
      let historyOpen = readSession(prefix + "history", false);
      let folded = readSession(prefix + "folded", false);
      let autoClip = readSession(prefix + "autoClip", true);
      let verification = null;
      let nextCheckAt = 0;
      let pageStamp = "";
      let active = true;
      const dirty = () => rowEdits.size + rowDeletes.size > 0;
      const selectedWeek = () => plan?.weeks.find((week) => week.weekEnd === focusWeek);
      const itemsOf = (week) => week.items || week.entries;
      const userOptions = () => plan?.weeks.some((week) => itemsOf(week).some((item) => item.match || item.override));
      const nHours = (value) => String(round1(value));
      const actionKey = (p) => JSON.stringify([p.key, p.signature, revision]);
      const waiting = () => verification && !verification.verified;
      const clearEdits = () => { rowEdits.clear(); rowDeletes.clear(); editBaseline = null; };
      const shortDate = (end) => end ? end.slice(5).replace("-", "/") : "未知周";
      const weekDays = (end) => dayFields.map((_, index) => {
        const date = new Date(`${end}T12:00:00`);
        date.setDate(date.getDate() - 6 + index);
        return date;
      });
      function dateRange(end, compact = false) {
        if (!end) return "等待 TIM 工时表";
        const dates = weekDays(end);
        const a = dates[0], b = dates[6];
        if (compact) return `${shortDate(isoDate(a))} – ${shortDate(end)}`;
        const year = (d) => `${d.getFullYear()} 年 `;
        const month = (d) => `${d.getMonth() + 1} 月 `;
        const cross = a.getFullYear() !== b.getFullYear();
        return `${year(a)}${month(a)}${a.getDate()} 日 – ${cross ? year(b) : ""}${cross || a.getMonth() !== b.getMonth() ? month(b) : ""}${b.getDate()} 日`;
      }

      function getPage() {
        try {
          const vm = findTimesheetVm();
          const end = pageWeekInfo().weekEnd;
          if (!end || !Array.isArray(vm.$data.tableData)) return null;
          const table = vm.$data.tableData;
          const id = String(vm.$data.timesheetId ?? "");
          const signature = pageTableSignature(table);
          return { vm, table, id, end, signature, key: weekKey(vm), total: totalOfRows(table) };
        } catch { return null; }
      }

      function setStatus(message, kind = "") {
        status.textContent = message || "";
        status.className = `status ${kind}`;
      }
      function setEngBatchStatus(message, kind = "") {
        engBatchStatusEl.textContent = message || "";
        engBatchStatusEl.className = `eng-batch-status ${kind}`;
      }
      function resetTop() {
        mainCol.scrollTop = 0;
        $(".work").scrollTop = 0;
      }
      function bump() {
        revision++;
        confirmation = "";
      }

      // Drag/resize share a single pointer capture. A wide queue never overwrites
      // the position or width saved for the single-column view.
      function applyRect(saved) {
        if (folded) return;
        const width = Math.min(innerWidth - 12, Math.max(340, saved?.width || Math.min(historyOpen ? 900 : 520, innerWidth - 24)));
        const height = Math.min(innerHeight - 12, Math.max(380, saved?.height || Math.min(800, innerHeight - 32)));
        const left = Math.max(0, Math.min(innerWidth - width, saved?.left ?? innerWidth - width - 16));
        const top = Math.max(0, Math.min(innerHeight - height, saved?.top ?? innerHeight - height - 16));
        Object.assign(root.style, { width: width + "px", height: height + "px", top: top + "px", left: left + "px", right: "auto", bottom: "auto" });
      }
      const rectKey = () => prefix + (historyOpen ? "wideRect" : "rect");
      function restoreRect() {
        let saved;
        try { saved = JSON.parse(localStorage.getItem(rectKey())); } catch {}
        applyRect(saved);
      }
      function startPointer(event) {
        if (event.button !== 0 || event.target.closest("button, input, a, select, label, .tools-menu")) return;
        const handle = event.currentTarget;
        const resize = handle !== head;
        const start = root.getBoundingClientRect();
        const { pointerId, clientX, clientY } = event;
        event.preventDefault();
        handle.setPointerCapture(pointerId);
        handle.onpointermove = (move) => {
          const dx = move.clientX - clientX, dy = move.clientY - clientY;
          applyRect({ left: start.left + (resize ? 0 : dx), top: start.top + (resize ? 0 : dy),
            width: start.width + (resize ? dx : 0), height: start.height + (resize ? dy : 0) });
        };
        handle.onlostpointercapture = () => {
          handle.onpointermove = handle.onlostpointercapture = null;
          try { localStorage.setItem(rectKey(), JSON.stringify(root.getBoundingClientRect())); } catch {}
        };
      }
      listen(head, "pointerdown", startPointer);
      listen($(".grip"), "pointerdown", startPointer);
      listen(window, "resize", restoreRect);

      function setFolded(value) {
        folded = value;
        writeSession(prefix + "folded", value);
        root.classList.toggle("folded", value);
        if (value) {
          if (run) stopRun("已暂停批量处理。");
          $(".reopen").focus({ preventScroll: true });
        } else {
          restoreRect();
          render();
          $('[data-action="fold"]').focus({ preventScroll: true });
        }
      }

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
          return `<div class="notice-row" data-notice-id="${escapeHtml(id)}"><span class="notice-level ${level}"></span><span class="notice-text">${escapeHtml(item.text)}</span>${/^https?:\/\//i.test(item.url) ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">详情</a>` : ""}<button type="button" data-notice-close="1" aria-label="关闭">×</button></div>`;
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

      function renderFieldCheck(result) {
        if (result.skipped) {
          const retry = result.retryable ? '<button type="button" data-field-action="retry">重试核对</button>' : "";
          fieldCheck.hidden = false;
          fieldCheck.innerHTML = `<div class="field-check-head"><b>字段体检</b><span class="field-check-state warn">${escapeHtml(result.skipped)}</span>${retry}</div>`;
          const retryButton = fieldCheck.querySelector('[data-field-action="retry"]');
          if (retryButton) retryButton.addEventListener("click", () => retryCheck());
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
        const head = `<div class="field-check-head"><b>字段体检</b><span class="field-check-state ${stateClass}">${escapeHtml(stateText)}</span>${blocking ? '<button type="button" data-field-action="auto">重新核对</button>' : ""}</div>`;
        const items = issues.slice().sort((a,b) => Number(b.kind === "value") - Number(a.kind === "value")).slice(0, 12).map((issue) => {
          const title = `${issue.rowNo ? `第 ${issue.rowNo} 行 · ` : ""}${escapeHtml(issue.field || "字段")}`;
          if (issue.kind === "desc") {
            return `<div class="field-issue"><div class="field-issue-head">${title}</div><div class="field-issue-note strong">${escapeHtml(issue.note)}：${escapeHtml(String(issue.value || "").slice(0, 60))}</div></div>`;
          }
          if (issue.kind === "warn") {
            return `<div class="field-issue"><div class="field-issue-head">${title}</div><div class="field-issue-note">${escapeHtml(issue.note)}</div></div>`;
          }
          const options = issue.options || [];
          const select = options.length && issue.colIndex >= 0 ?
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
        if (autoButton) autoButton.addEventListener("click", () => retryCheck());
      }


      function canReadSheet(text) {
        const rows = splitSheetRows(text);
        return hasTimesheetHeader(rows) || rows.some(looksLikeFullTemplateRow) || rows.some(looksLikeCompactTimesheetRow);
      }
      function storeText(value) {
        inputText = value;
        try {
          if (value.trim()) sessionStorage.setItem(STORAGE_KEY, value);
          else sessionStorage.removeItem(STORAGE_KEY);
        } catch {}
      }
      function readText() {
        try { return sessionStorage.getItem(STORAGE_KEY) || ""; } catch { return ""; }
      }
      function storeOptions() {
        if (!plan?.weeks.length) return writeSession(prefix + "choices", null);
        const choices = plan.weeks.map((week) => ({
          end: week.weekEnd, source: planWeekSig(week, true),
          selections: itemsOf(week).map((item) => ({
            from: rowSignature(originalOf(item)), match: item.match, override: item.override,
          })).filter((opt) => opt.match || opt.override),
        })).filter((entry) => entry.selections.length);
        writeSession(prefix + "choices", choices.length ? choices : null);
      }
      function rebuildPlan(text, restore) {
        plan = buildPlan(text, descRuleTransform);
        const choices = restore ? readSession(prefix + "choices", []) : [];
        for (const week of plan.weeks) {
          const saved = choices.find((opt) => opt.end === week.weekEnd && opt.source === planWeekSig(week, true));
          if (!saved) continue;
          for (const item of itemsOf(week)) {
            const index = saved.selections.findIndex((opt) => opt.from === rowSignature(originalOf(item)));
            if (index < 0) continue;
            const [opt] = saved.selections.splice(index, 1);
            if (opt.match) item.match = opt.match;
            if (opt.override) item.override = opt.override;
          }
        }
        const available = (date) => plan.weeks.find((w) => w.weekEnd === date);
        focusWeek = (available(current?.end) || available(focusWeek) || plan.weeks[0])?.weekEnd || "";
      }
      function noFieldIssues() {
        return !fieldBusy && !inputError && !fields?.issues?.some((it) => it.kind === "value");
      }
      function resetInputState() {
        importId++;
        clearTimeout(descRuleTimer);
        carry = plan = fields = null;
        fixes = [];
        inputError = pendingPaste = "";
        fieldBusy = false;
        viewMode = "plan";
        expandedTargets.clear();
        duplicateChoices.clear();
        openDetails.clear();
        $(".clipboard-choice").hidden = true;
        fieldCheck.hidden = true;
        fieldCheck.replaceChildren();
        descBar.open = false;
        bump();
      }
      function clearInput() {
        stopRun();
        resetInputState();
        storeText("");
        storeOptions();
        writeSession(DESC_RULE_KEY, null);
        descRule = { mode: "replace", from: "", to: "" };
        loadDescRule();
        batch = null;
        writeSession(prefix + "queue", null);
        resetTop();
      }
      async function importText(text, restore = false) {
        if (!restore) stopRun();
        if (!restore && verification?.verified) {
          storeProof(null);
        }
        resetInputState();
        const token = importId;
        batch = null;
        storeText(text);
        if (!restore) storeOptions();
        try {
          rebuildPlan(text, restore);
          if (plan.mode === "empty") { refreshBatch(); return; }
          fieldBusy = true;
          render();
          const inspected = await inspectSheet(text);
          if (!active || token !== importId) return;
          fields = inspected;
          fixes = fields.fixes.filter((fix) => fix.colIndex >= 0);
          if (fixes.length) {
            const rows = fields.rows.map((row) => row.slice());
            for (const f of fixes) rows[f.rowIndex][f.colIndex] = f.to;
            const fixed = sheetTextFromRows(rows);
            if (fixed !== text) {
              storeText(fixed);
              rebuildPlan(fixed, restore);
              const finalFields = await inspectSheet(fixed);
              if (!active || token !== importId) return;
              fields = finalFields;
            }
          }
          if (fields.issues.length || fields.retryable) renderFieldCheck(fields);
        } catch (err) {
          if (!active || token !== importId) return;
          plan = null;
          inputError = err.message || String(err);
        } finally {
          if (active && token === importId) {
            fieldBusy = false;
            if (plan?.weeks.length > 1 && !restore) setHistory(true, false);
            refreshBatch(restore);
            render();
            resetTop();
          }
        }
      }
      function applyCellFix(rowIndex, colIndex, value) {
        const rows = splitSheetRows(inputText);
        if (!rows[rowIndex] || colIndex < 0) return;
        rows[rowIndex][colIndex] = value;
        importText(sheetTextFromRows(rows));
      }
      function retryCheck() {
        state.myEng.loadedAt = 0;
        for (const cache of Object.values(state.cache)) cache.clear();
        seenLookups.clear();
        rowLookupState.failed.clear();
        return importText(inputText, true);
      }

      function receiveText(raw, explicit, replace = false) {
        if (!raw || !raw.trim() || !active) return;
        const text = raw.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
        if (!canReadSheet(text)) {
          if (explicit) setStatus("没有识别出工时表，请复制 Excel 表头和数据行。", "warn");
          return;
        }
        lastClipboardText = text;
        if (text === inputText && !replace && !verification?.verified) {
          if (explicit) setStatus("已识别相同数据，当前预览已保留，未重复填入。");
          return;
        }
        if (busy || dirty() || waiting() || (!replace && (carry || userOptions() || run || (!explicit && (inputText || viewMode === "rows"))))) {
          pendingPaste = text;
          $(".clipboard-choice").hidden = false;
          setStatus(waiting() ? "请先在 TIM 保存并核对本周，再替换预览。" :
            dirty() ? "请先应用或放弃本周编辑。" : "已保留当前内容，可在上方选择是否替换。", "warn");
          resetTop();
          return;
        }
        importText(text);
      }
      async function readClipboard(explicit = false) {
        if (clipBusy || !active || folded || (!explicit && (!autoClip || busy || document.hidden || !document.hasFocus()))) return;
        clipBusy = true;
        try {
          if (!explicit) {
            if (!navigator.clipboard?.readText || !navigator.permissions?.query) return;
            const permission = await navigator.permissions.query({ name: "clipboard-read" });
            if (permission.state !== "granted") return;
          }
          const raw = await navigator.clipboard.readText();
          if (!active || folded || !explicit && !autoClip) return;
          const text = raw.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
          if (explicit || text !== lastClipboardText) receiveText(text, explicit);
          if (!raw.trim() && explicit) setStatus("剪贴板为空，请复制 Excel 区域后按 Ctrl+V。", "warn");
        } catch {
          if (explicit) setStatus("请在此处按 Ctrl+V 粘贴 Excel 工时。");
        } finally { clipBusy = false; }
      }

      function applyRule() {
        clearTimeout(descRuleTimer);
        descRule = { mode: descModeEl.value, from: descFromEl.value, to: descToEl.value };
        descBar.classList.toggle("uniform", descRule.mode === "uniform");
        storeDescRule();
        if (!inputText || !plan?.weeks.length) return;
        stopRun();
        bump();
        rebuildPlan(inputText, true);
        refreshBatch();
        render();
      }
      function scheduleRule() {
        if (busy) return;
        stopRun();
        bump();
        fillButton.disabled = true;
        clearTimeout(descRuleTimer);
        descRuleTimer = setTimeout(applyRule, 220);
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
        if (!clean || !active) return;
        if (state.systemErrors.some((entry) => entry.text === clean)) return;
        state.systemErrors.push({ text: clean, source: source || "TIM", at: Date.now() });
        if (state.systemErrors.length > 6) state.systemErrors.splice(0, state.systemErrors.length - 6);
        stopRun();
        renderSystemErrors();
        setStatus("TIM 返回报错，已抓到；点上方“查看并修正全部行”直接在面板里改，不用回 Excel。", "error");
        try {
          const tokens = systemErrorTokens();
          const rows = pageRows().filter((row) => !isBlankRow(row));
          const hit = tokens.length && rows.some((row) => rowHitTokens(row, tokens));
          if (viewMode === "rows") render();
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
              if (!this.__copilotRead && watchUrl(this.__bomUrl) && (method === "POST" || method === "PUT" || method === "PATCH")) {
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

      async function ensureRowsDictionaries(items) {
        if (viewMode !== "rows") return;
        let needRender = false;
        if (!state.myEng.byCode.size && Date.now() - rowLookupState.lastEngLoad > 5000) {
          rowLookupState.lastEngLoad = Date.now();
          try {
            await loadMyEngLists(false);
            needRender = true;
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
            needRender = true;
          }).finally(() => {
            rowLookupState.loading.delete(key);
          }));
        });
        if (jobs.length) await Promise.all(jobs);
        if (active && !busy && needRender && viewMode === "rows") redrawKeepingFocus();
      }

      function optionProblem(row) {
        const hits = state.myEng.byCode.get(looseKey(row.engCode)) || [];
        if (state.myEng.loadedAt && !hits.some((hit) => hit.type === row.type)) return `项目 ${row.engCode} 不在 ${row.type} 清单内，请重新选择。`;
        const lookup = state.cache.lookups.get(`${row.type}:${row.engCode}`);
        if (lookup && !lookup.engActivities?.some((a) => String(a.code) === String(row.activity))) {
          return `项目 ${row.engCode} 不支持活动 ${row.activity || "（空）"}，请重新选择活动。`;
        }
        return "";
      }

      function loadOptions(row) {
        const key = `${row.type}:${row.engCode}`;
        if (!row.engCode || !row.type || seenLookups.has(key)) return;
        const requests = [];
        if (!state.myEng.loadedAt) requests.push(loadMyEngLists(false));
        if (!state.cache.lookups.has(key)) requests.push(getLookup(row.type, row.engCode));
        if (!requests.length) return;
        seenLookups.add(key);
        Promise.all(requests).then(() => {
          if (active && !busy && viewMode === "plan") redrawKeepingFocus();
        }).catch(() => {
          rowLookupState.failed.add(key);
          if (active && !busy) redrawKeepingFocus();
        });
      }

      function editor(row, index, role) {
        const field = (name) => `data-${role}-field="${name}" data-${role}-index="${index}" id="cp-${role}-${index}-${name}"`;
        const options = (name, label, list) => `<label>${label}<select ${field(name)}>${selectOptionsHtml(list, row[name])}</select></label>`;
        const projects = engsForType(state.myEng, row.type).map((hit) => ({ value: hit.code, label: `${hit.code} · ${hit.name}` }));
        const lookup = state.cache.lookups.get(`${row.type}:${row.engCode}`);
        const activities = (lookup?.engActivities || []).map((item) => ({ value: item.code, label: `${item.code} · ${item.description || item.name || ""}` }));
        const problem = optionProblem(row);
        const unavailable = state.myEng.error || rowLookupState.failed.has(row.type + ":" + row.engCode) ||
          (state.myEng.loadedAt && !state.myEng.byCode.size);
        const hint = unavailable ? '项目或活动清单暂时不可用，已保留当前值。 <button type="button" data-action="reloadOptions">重试</button>' :
          !state.myEng.loadedAt || !lookup ? "正在读取项目和活动清单…" : "";
        const desc = descriptionMatcher();
        const text = desc && row.description && !desc.test(row.description) ? "描述包含 TIM 不接受的字符，请检查。" : "";
        return `<div class="ts-grid">
          ${options("type", "项目类型", ["P","C","N"].map((value) => ({ value, label: TYPE_LABELS[value] })))}
          ${options("timeType", "工时类型", currentTimeTypes().map((t) => ({ value: t.value, label: t.value + " · " + t.label })))}
          ${options("engCode", "项目", projects)}
          ${options("activity", "活动", activities)}
          <label class="wide">工作描述<input type="text" value="${esc(row.description)}" ${field("description")} spellcheck="false"></label>
          ${hint ? `<div class="muted wide">${hint}</div>` : ""}
          ${(role === "row" && problem) || text ? `<div class="error wide">${esc(problem || text)}</div>` : ""}
        </div>`;
      }
      function dayInputs(row, index, role) {
        return `<div class="ts-days">${dayFields.map((day, i) => `<label>${dayNames[i]}<input type="text" inputmode="decimal"
          aria-label="第 ${index + 1} 行${dayNames[i]}工时" value="${esc(row[day] ?? "")}" placeholder="–"
          id="cp-${role}-${index}-${day}" data-${role}-field="${day}" data-${role}-index="${index}"></label>`).join("")}</div>`;
      }

      function entryWithHours(row, index, hours) {
        const entry = asEntry(row, index);
        for (const day of dayFields) entry.hoursByDay[day] = sheetHours(hours[day], index + 1, day);
        return entry;
      }
      function carryEntries(strict = false) {
        const chosen = [];
        carry.problem = "";
        carry.entries.forEach((entry, i) => {
          if (!carry.selected.has(i)) return;
          if (carry.includeHours) { chosen.push(entry); return; }
          try {
            chosen.push(entryWithHours(entry, i, carry.hours[i]));
          } catch (error) {
            if (strict) throw error;
            carry.problem = error.message;
          }
        });
        return chosen;
      }
      function carryHtml() {
        const choices = carry.entries.map((entry, i) => {
          const included = carry.selected.has(i);
          return `<div class="copy-line"><label class="line">
            <input type="checkbox" data-copy-index="${i}" ${included ? "checked" : ""}>
            <span><b>${esc(entry.description || entry.engCode)}</b>
            <small>${esc(meta(entry))}</small>${entry.timeType !== "01" ? '<small class="warn">加班或其他工时，请核对本周审批</small>' : ""}</span>
            <strong>${totalOfRows([entry])} h</strong></label>
            ${included && !carry.includeHours ? dayInputs(carry.hours[i], i, "copy") : ""}</div>`;
        }).join("");
        return `<div class="bar"><strong>选择上周工时</strong><label class="line"><input type="checkbox" data-copy-hours ${carry.includeHours ? "checked" : ""}>带入上周小时</label></div>${choices}`;
      }

      async function beginCarry() {
        const snapshot = capturePage();
        const { entries, upId } = await lastWeekEntries(snapshot);
        if (!active || snapshot.vm.$data.upTimesheetId !== upId) throw new Error("上周数据已变化，请重新读取。");
        clearInput();
        carry = {
          key: snapshot.key, entries, includeHours: true, hours: entries.map(() => ({})),
          selected: new Set(entries.flatMap((row, i) => row.timeType === "01" ? [i] : [])),
        };
      }

      function editedRows() {
        const table = current.table.filter((row) => !rowDeletes.has(row));
        return table.map((row) => rowEdits.has(row) ? { ...row, ...rowEdits.get(row) } : row);
      }
      function editedEntries() {
        if (editBaseline) assertSamePage(editBaseline);
        const edits = [];
        current.table.forEach((row, index) => {
          if (rowDeletes.has(row) || !rowEdits.has(row)) return;
          const target = { ...row, ...rowEdits.get(row) };
          const problem = optionProblem(target);
          if (problem) throw new Error(problem);
          const entry = entryWithHours(target, index, target);
          if (!totalOfRows([entry])) throw new Error(`第 ${index + 1} 行工时为 0，请填上工时或选择删除此行。`);
          edits.push({ row, entry });
        });
        return edits;
      }

      function renderRowsView() {
        if (!current) return;
        const rows = current.table.map((row, index) => ({ row, index })).filter(({ row }) => !isBlankRow(row));
        const tokens = systemErrorTokens();
        const items = rows.map(({ row, index }) => {
          const deleted = rowDeletes.has(row);
          const hit = rowHitTokens(row, tokens);
          const target = { ...row, ...rowEdits.get(row) };
          const message = deleted ? "待删除" : hit ? "请核对 TIM 报错" : rowEdits.has(row) ? "已修改，未应用" : "";
          return `<div class="ts-row ${hit ? "row-error" : ""} ${deleted ? "row-deleted" : ""}">
            <div class="ts-row-head"><strong>${esc(row.engCode)}</strong>
              <span class="ts-row-total">${nHours(rowTotalHours(row))} h</span><span class="ts-row-state">${message}</span>
              <button type="button" data-row-action="delete" data-row-index="${index}">${deleted ? "撤销删除" : "删除此行"}</button>
            </div>${deleted ? "" : editor(target, index, "row") + dayInputs(target, index, "row")}
          </div>`;
        }).join("");
        const projected = editedRows();
        const after = totalOfRows(projected);
        preview.innerHTML = totalsHtml(current.total, after, dirty() ? "预计本周合计" : "本周合计") +
          (items || note("本周暂无工时", "回到填报预览，可粘贴 Excel 或沿用上周。")) + approvals(projected) + extraInfo(projected);
        renderPoc(projected);
        ensureRowsDictionaries(rows);
        if (!dirty()) {
          if (waiting()) return verificationFooter();
          return footer("暂无修改", null, verification?.verified ? "已核对" : "本周明细", "修改上方项目或工时后，直接应用到本周表格。");
        }
        const discard = ["放弃修改", "discard"];
        try {
          const edits = editedEntries();
          const count = edits.length + rowDeletes.size;
          const needConfirm = rowDeletes.size && confirmation !== actionKey(current);
          footer(`${rowDeletes.size && !needConfirm ? "确认" : ""}应用 ${count} 行修改`, "edit", "修改中",
            rowDeletes.size ? `将删除 ${rowDeletes.size} 行，应用后本周合计 ${after} 小时。` : "仅应用本周修改，不会重复填入 Excel。",
            rowDeletes.size ? "warn" : "", discard);
          action.ask = needConfirm;
        } catch (err) {
          footer("请先检查修改", null, "待修正", err.message, "error", discard);
        }
      }

      function changeRow(el) {
        if (!current || busy) return;
        const row = current.table[Number(el.dataset.rowIndex)];
        if (!row) return;
        if (!dirty()) editBaseline = capturePage();
        if (el.dataset.rowAction === "delete") {
          if (!rowDeletes.delete(row)) rowDeletes.add(row);
        } else {
          const name = el.dataset.rowField;
          const patch = { ...rowEdits.get(row) };
          if (el.value === String(row[name] ?? "")) delete patch[name];
          else patch[name] = el.value;
          if (Object.keys(patch).length) rowEdits.set(row, patch);
          else rowEdits.delete(row);
        }
        if (!dirty()) editBaseline = null;
        bump();
        redrawKeepingFocus();
      }
      async function saveEdits() {
        const snapshot = editBaseline;
        const edits = editedEntries();
        const result = edits.length ? await validateAndBuild(edits.map((it) => it.entry), setStatus) : { rows: [] };
        if (!active || snapshot !== editBaseline) throw new Error("修改已变化，请重新预览。");
        const replacements = new Map();
        edits.forEach(({ row }, index) => {
          const next = result.rows[index];
          // Keep the original TIM row id and untouched approval fields on a simple
          // text/hour edit. A different project or time type needs fresh metadata.
          const same = JSON.stringify(rowFields(row)) === JSON.stringify(rowFields(next));
          const patch = same ? Object.fromEntries(["description", ...dayFields].map((key) => [key, next[key]])) : next;
          replacements.set(row, recalcRow({ ...row, ...patch }));
        });
        const draft = snapshot.rows.filter((row) => !rowDeletes.has(row)).map((row) => replacements.get(row) || row);
        commitTable(snapshot, draft, { keepBlank: !!rowDeletes.size });
        clearEdits();
      }


      function note(title, text = "", kind = "") {
        return `<div class="note ${kind}"><strong>${esc(title)}</strong>${esc(text)}</div>`;
      }
      function details(key, title, html, sub = "") {
        return `<details data-detail="${key}" ${openDetails.has(key) ? "open" : ""}><summary>${esc(title)}${sub ? `<span>${esc(sub)}</span>` : ""}</summary>${html}</details>`;
      }
      function totalsHtml(before, after, title = "预计本周合计") {
        const delta = round1(after - before);
        const text = delta ? `本次${delta < 0 ? "减少" : "增加"} ${nHours(Math.abs(delta))} h` : "本周总数不变";
        return `<div class="totals">
          <div><div class="muted">${esc(title)}</div><span class="value">${nHours(after)}</span><span class="unit">小时</span></div>
          <div class="impact"><div class="muted">修改前 ${nHours(before)} h</div><strong>${text}</strong></div></div>`;
      }
      function gridHtml(rows, end, before = []) {
        const shown = rows.filter((row) => !isBlankRow(row));
        if (!shown.length) return note("本周暂无工时", "在 Excel 中复制工时，或从上周选择要沿用的项目。");
        const dates = weekDays(end);
        const header = dates.map((date, i) => `<th scope="col">${dayNames[i]}<small>${date.getDate()}</small></th>`).join("");
        const totals = dayFields.map(() => 0);
        const body = shown.map((row) => {
          const old = before.find((r) => r.$index != null && r.$index === row.$index);
          const cells = dailyValues(row).map((v, i) => {
            totals[i] += v;
            const from = old ? parseNumber(old[dayFields[i]]) : v;
            const style = from !== v ? (from > v ? "less" : "changed") : !v ? "blank" : "";
            const tip = from !== v ? `${from} → ${v} 小时` : `${v} 小时`;
            return `<td class="${style}" title="${dayNames[i]} ${tip}">${v || "–"}</td>`;
          }).join("");
          const name = row.description || row.engName || row.activity || "未填描述";
          return `<tr><th scope="row" title="${esc(name)}"><strong>${esc(name)}</strong><code>${esc(row.engCode)}${row.timeType !== "01" ? " · " + esc(row.timeType) : ""}</code></th>${cells}<td>${totalOfRows([row])}</td></tr>`;
        }).join("");
        return `<table class="sheet" aria-label="${esc(dateRange(end))} 每日工时"><thead><tr><th scope="col">项目</th>${header}<th scope="col">合计</th></tr></thead>
          <tbody>${body}</tbody><tfoot><tr><th scope="row">每日合计</th>${totals.map((v) => `<td>${round1(v) || "–"}</td>`).join("")}<td>${totalOfRows(shown)}</td></tr></tfoot></table>`;
      }
      function meta(row) {
        return [row.type, row.engCode, row.activity, `工时类型 ${row.timeType}`, [row.loc1, row.loc2].filter(Boolean).join(" / ")].filter(Boolean).join(" · ");
      }
      function dayText(row) {
        return dailyValues(row).map((v, i) => v ? `${dayNames[i]} ${v} h` : "").filter(Boolean).join("，") || "无工时";
      }
      function extraInfo(rows) {
        const list = rows.filter((row) => !isBlankRow(row));
        if (!list.length) return "";
        const byType = ["C", "P", "N"].map((type) => `${type} ${totalOfRows(list.filter((r) => r.type === type))} h`);
        const weekend = round1(list.reduce((sum, row) => sum + dailyValues(row)[0] + dailyValues(row)[1], 0));
        const body = `<div class="muted">工作日 ${nHours(totalOfRows(list) - weekend)} h · 周末 ${weekend} h　${byType.join(" · ")}</div>` +
          list.map((row, i) => `<div class="detail"><strong>${i + 1}. ${esc(row.description || "未填描述")}</strong>
            <div>${esc(meta(row))}</div><small>${esc(row.engName || "")} ${esc(row.activityDescription || "")}</small></div>`).join("");
        return details("fields", "查看项目、活动与地点", body, `${list.length} 行`);
      }
      function approvals(rows) {
        const others = rows.filter((r) => !isBlankRow(r) && r.timeType && r.timeType !== "01");
        if (!others.length) return "";
        const evidence = featureFlag("ts:timesheet:otApprovalEvidence") ? "、审批材料" : "";
        return note(`加班 / 其他工时 · ${totalOfRows(others)} 小时`,
          `${others.map((r) => r.engCode + " (" + r.timeType + ")").join("、")}。请在 TIM 核对本周审批人、说明${evidence}。助手不会代填。`, "warn");
      }
      function renderPoc(rows) {
        const result = checkTimesheetDescriptions(rows.filter((r) => !isBlankRow(r)).map((row, i) => ({ ...row, $index: i })));
        if (!result.total) { poc.innerHTML = ""; return; }
        const stats = [result.invalid && `${result.invalid} 条需修改`, result.notes && `${result.notes} 条需复核`, result.unknown && `${result.unknown} 条未分类`].filter(Boolean);
        const list = result.issues.map((issue) => `<div class="poc-issue"><strong>第 ${issue.row} 行 · ${esc(statusText[issue.status])}</strong>
          <div>${esc(reasonText[issue.reason] || issue.reason)}</div><small>${esc(issue.description)}</small></div>`).join("");
        poc.innerHTML = details("desc", "描述检查", `<div class="muted">试用功能，仅检查描述文字，不校验 SG 单号，不阻止填写。</div>${list}`,
          result.missingDescription ? "缺少描述列" : stats.join(" · ") || `${result.valid} 条通过`);
      }

      function footer(label, kind, badge, hint, tone = "", extra = null) {
        statusBadge.textContent = badge;
        statusBadge.className = "status-badge " + tone;
        fillButton.textContent = busy ? "正在处理…" : checking && kind === "verify" ? "正在核对…" : label;
        fillButton.disabled = !kind || busy || (checking && kind === "verify");
        alternate.hidden = !extra;
        alternate.disabled = busy;
        if (extra) { alternate.textContent = extra[0]; alternate.dataset.action = extra[1]; }
        else delete alternate.dataset.action;
        $('.tools [data-action="undo"]').hidden = extra?.[1] === "undo";
        setStatus(hint, tone);
        action = kind && current ? { kind, key: actionKey(current) } : null;
        $(".reopen span").textContent = waiting() ? "待在 TIM 保存" : "工时助手";
      }

      function duplicatesHtml(entries, duplicates) {
        if (!duplicates.length) return "";
        const potential = totalOfRows([...current.table, ...entries]);
        const all = duplicates.every((hit) => hit.exact);
        const title = `${duplicates.length} 行${all ? "重复" : "可能重复"} · 全部追加将从 ${current.total} 变为 ${potential} 小时`;
        return note(title, "默认跳过重复行。确实需要另加时，勾选对应行后再确认。", "warn") +
          duplicates.map(({ index, row, exact }) => `<label class="line">
            <input type="checkbox" data-duplicate="${index}" ${duplicateChoices.has(index) ? "checked" : ""}>
            <span>${esc(row.engCode)} · ${esc(row.description)}<small>${exact ? "完全相同" : "同一项目、活动与日期"} · ${esc(dayText(row))}</small></span>
            <strong>再加 ${totalOfRows([row])} h</strong></label>`).join("");
      }
      function fieldMessage(entries, hasOverlap) {
        const count = fields?.inspected || entries.length;
        const result = fields?.skipped || (fields?.issues?.length ? "请查看上方字段提示" : `${count} 行已通过字段核对`);
        const notes = [];
        if (!hasOverlap) notes.push("未发现与本周重复的工时。");
        if (fixes.length) notes.push(`已修正 ${fixes.length} 处，${fixes.slice(0,3).map((f) => `${f.field}「${f.from || "空"} → ${f.to}」`).join("、")}。`);
        return note(result, notes.join(""), fields?.skipped || fixes.length ? "warn" : "");
      }
      function renderAppend() {
        const entries = carry ? carryEntries() : plan.entries;
        const { additions, duplicates } = appendSelection(current.table, entries, duplicateChoices);
        const projected = [...current.table, ...additions];
        const after = totalOfRows(projected);
        const added = totalOfRows(additions);
        const before = current.total;
        const key = actionKey(current);
        const blank = additions.some((row) => !totalOfRows([row]));
        const intentional = duplicates.some(({ index }) => duplicateChoices.has(index));
        const lines = carry ? carryHtml() : "";
        const helper = carry ? "" : fieldMessage(entries, duplicates.length);
        preview.innerHTML = `<div class="summary-block">${totalsHtml(before, after)}</div>${lines}
          ${duplicatesHtml(entries, duplicates)}${gridHtml(projected, current.end)}${helper}${approvals(projected)}${extraInfo(projected)}`;
        renderPoc(projected);
        const back = carry ? ["取消沿用", "clear"] : null;
        if (carry?.problem) return footer("请检查工时", null, "待修正", carry.problem, "error", back);
        if (!entries.length) return footer("先勾选项目", null, "沿用上周", "只复制你选中的行，审批信息不沿用。", "", back);
        if (blank) return footer("请补齐工时", null, "待补齐", carry ? "请为已选行填写每日小时，或取消勾选。" : "有一行没有工时，请补齐后再粘贴。", "warn", back);
        if (!additions.length) return footer("跳过重复行", "skip", "检查重复", `本周已有 ${before} 小时。默认跳过 ${duplicates.length} 行，不会重复追加。`, "warn", back);
        const label = carry ? `沿用 ${additions.length} 行` : "填入本周";
        const confirm = intentional && confirmation === key;
        footer(`${confirm ? "确认追加" : label} · ${added} 小时`, "append", intentional ? "检查重复" : "待填入",
          intentional ? `含重复记录，继续将从 ${before} 变为 ${after} 小时。${confirm ? "再次点击确认追加。" : ""}` :
          `本次增加 ${additions.length} 行${duplicates.length ? "，跳过 " + duplicates.length + " 行重复记录" : ""}，保留已有工时。`,
          intentional ? "warn" : "", back);
        action.entries = additions;
        action.ask = intentional && !confirm;
      }


      function changesHtml(diff) {
        const changes = diff.changes.map((entry) => `${entry.engCode} / ${entry.activity} · ${dayLabel(entry.day)}　${entry.from} → ${entry.to} h`);
        const desc = diff.descChanges.map((entry) => `${entry.engCode} / ${entry.activity} · 描述「${entry.from}」→「${entry.to}」`);
        const added = diff.newEntries.map((row) => `新增 ${meta(row)} · ${dayText(row)}`);
        const cleared = diff.clearedRows.map((row) => `移除已清零的 ${meta(row)}`);
        const missing = diff.misses.map((row) => `未找到转出行，跳过 ${meta(row)}`);
        const lines = [...changes, ...desc, ...added, ...cleared, ...missing];
        if (!lines.length) return "";
        return `<div class="note"><strong>本次变动</strong>${lines.map((t) => `<div>${esc(t)}</div>`).join("")}</div>`;
      }

      function conflictHtml(diff) {
        return diff.conflicts.map((entry, i) => {
          const { item, index, candidates, role, allowNew } = entry;
          const who = entry.confirmDebit ? "仍需扣减的原行" : role === "target" ? "转入行" : role === "source" ? "转出行" : "对应行";
          const options = candidates.map(({ row, index: rowIndex }, j) => {
            return `<label class="line"><input type="radio" name="cp-choice-${i}" data-conflict="${i}" value="${j}">
             <span>第 ${rowIndex + 1} 行 · ${esc(row.description || "未填描述")}<small>${esc(meta(row))} · ${esc(dayText(row))}</small></span>
             <strong>${totalOfRows([row])} h</strong></label>`;
          }).join("");
          return `<fieldset class="conflict"><legend>第 ${index + 1} 项 · 选择${who}</legend>
            <strong>${esc(targetOf(item).engCode)} · ${esc(targetOf(item).description)} · ${esc(dayText(item))}</strong>
            ${entry.expired ? '<div class="warn">原先选择的行已变化，请重新选择。</div>' : ""}
            ${options}
            ${allowNew ? `<label class="line"><input type="radio" name="cp-choice-${i}" data-conflict="${i}" value="new">单独新增一行</label>` : ""}
            <label class="line"><input type="radio" name="cp-choice-${i}" data-conflict="${i}" value="skip">跳过此项</label></fieldset>`;
        }).join("");
      }

      function targetItemsHtml(week) {
        return itemsOf(week).map((item, index) => {
          const desired = targetOf(item);
          const expanded = expandedTargets.has(index);
          if (expanded || item.override) loadOptions(desired);
          const changed = planKey(originalOf(item)) !== planKey(desired);
          const label = item.match?.skip ? "已跳过" : item.match ? "已选择对应方式" : "";
          const controls = `<button type="button" data-target-action="edit" data-target-index="${index}" aria-expanded="${expanded}">${expanded ? "收起编辑" : "换项目 / 活动"}</button>`;
          const reset = item.override || item.match ? `<button class="link" type="button" data-target-action="reset" data-target-index="${index}">撤销选择</button>` : "";
          const source = changed ? `<div class="muted">原行 · ${esc(meta(originalOf(item)))} · ${esc(originalOf(item).description)}</div>` : "";
          return `<div class="target-item"><div class="bar"><strong>${index + 1}. ${esc(desired.description || desired.engCode)}</strong>${controls}</div>
            ${source}<div>${esc(meta(desired))}</div><div class="teal">${esc(dayText(item))}</div>
            ${label ? `<strong class="warn">${label}</strong>` : ""}${reset}${expanded ? editor(desired, index, "target") : ""}</div>`;
        }).join("");
      }
      function renderTarget(week) {
        const wrong = week.weekEnd !== current.end;
        const items = targetItemsHtml(week);
        if (wrong) {
          const canJump = !!sheetId(week.weekEnd);
          const msg = `所选修订属于 ${dateRange(week.weekEnd)}，请先在 TIM 切换到对应周。`;
          preview.innerHTML = note("页面与目标周不同", msg, "warn") + items;
          return footer(canJump ? "切换到对应周" : "请先切换周次", canJump ? "jump" : null, "周次不符", msg, "warn");
        }
        const diff = planWeekChanges(week, current.table, current.id);
        const problem = itemsOf(week).filter((item) => !item.match?.skip && item.override).map((item) => optionProblem(targetOf(item))).find(Boolean);
        const blocked = diff.blocked || problem;
        const rows = blocked ? current.table : diff.projected;
        const top = blocked ? note("本周尚未修改", problem || diff.error, "warn") + conflictHtml(diff) :
          changesHtml(diff) + (diff.skipped.length ? note(`手动跳过 ${diff.skipped.length} 项`, "跳过的内容不会标为核对通过。", "warn") : "");
        preview.innerHTML = totalsHtml(current.total, blocked ? current.total : diff.expectedTotal, blocked ? "当前本周合计" : "预计本周合计") +
          top + (blocked ? "" : gridHtml(rows, current.end, current.table)) + approvals(rows) + items + extraInfo(rows);
        renderPoc(rows);
        if (blocked) {
          footer(problem ? "请重新选择活动或项目" : diff.conflicts.length ? "请先选择对应行" : "请核对修订数据", null, "待处理", problem || diff.error, "warn");
          action = { kind: "", diff, key: actionKey(current) };
          return;
        }
        if (diff.noop) {
          if (diff.skipped.length) return footer("已跳过所选项", null, "已跳过", "没有其他需要修改的内容。手动跳过的项未核对。", "warn");
          if (diff.misses.length) return footer("无需扣减", null, "已跳过", "没有找到对应的转出行，保留原表。");
          const saved = batch?.weeks.get(week.weekEnd)?.status === "matched";
          return footer("无需重复应用", null, saved ? "与 TIM 一致" : "页面已一致", "当前工时与目标一致。可在下方调整项目、活动或工时类型。");
        }
        const confirm = confirmation === diff.signature;
        const count = diff.changes.length + diff.descChanges.length;
        const label = confirm ? "确认应用" : "应用本周修订";
        footer(`${label} · ${diff.expectedTotal} 小时`, "target", confirm ? "待确认" : "待应用",
          `修改 ${count} 处，新增 ${diff.newEntries.length} 行，移除 ${diff.clearRows} 行。${confirm ? "再次点击确认，随后在 TIM 保存。" : "请核对上方变动。" }`);
        action.diff = diff;
        action.ask = !confirm;
      }

      function chooseTarget(el) {
        const week = selectedWeek();
        if (!week || busy) return;
        if (el.dataset.conflict != null) {
          if (action?.key !== actionKey(getPage() || {})) return render();
          const conflict = action?.diff?.conflicts[Number(el.dataset.conflict)];
          if (!conflict) return;
          const { item, role, candidates } = conflict;
          item.match = el.value === "skip" ? { skip: true } :
            { ...item.match, [role]: el.value === "new" ? "new" : candidates[Number(el.value)].key };
        } else {
          const index = Number(el.dataset.targetIndex);
          const item = itemsOf(week)[index];
          if (el.dataset.targetAction === "edit") {
            if (!expandedTargets.delete(index)) expandedTargets.add(index);
            render();
            return;
          }
          if (el.dataset.targetAction === "reset") delete item.override;
          else {
            const name = el.dataset.targetField;
            item.override = { ...item.override, [name]: el.value };
            if (String(item[name]) === el.value) delete item.override[name];
            if (!Object.keys(item.override).length) delete item.override;
          }
          delete item.match;
        }
        bump();
        storeOptions();
        refreshBatch(false, true);
        redrawKeepingFocus();
      }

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
            weekEnd: weekIsoFromStr(w.weekEndStr) || isoDate(w.weekEnd || w.weekEndStr),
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

      function sheetId(end) {
        if (current?.end === end && current.id) return current.id;
        return historyWeeks().find((w) => w.weekEnd === end)?.id || "";
      }

      const verificationKey = (key) => prefix + "verify:" + key;
      function loadProof(p) {
        const proof = readSession(verificationKey(p.key));
        if (proof?.key !== p.key || (proof.verified && proof.expected !== p.signature)) return null;
        return proof;
      }
      function storeProof(proof) {
        verification = proof;
        writeSession(verificationKey(current.key), proof);
        nextCheckAt = Date.now() + 6000;
      }
      function recordApplied(before, week, diff, origin) {
        const page = getPage();
        if (!page || page.key !== before.key) throw new Error("应用后 TIM 周次已变化，请回到原周核对。");
        const prior = waiting() ? verification.prior : before.signature;
        current = page;
        const sig = week ? planWeekSig(week) : "";
        const partial = !!((diff?.skipped?.length || diff?.misses?.length) || diff?.misses > 0);
        const proof = {
          key: page.key, id: page.id, end: page.end, expected: page.signature, prior, sig, partial,
          origin, before: before.total, after: page.total, at: Date.now(), verified: false,
        };
        storeProof(origin === "undo" && prior === page.signature ? null : proof);
        const q = batch?.weeks.get(page.end);
        if (q) {
          q.status = !verification ? "pending" : "waiting";
          q.note = !verification ? "已撤销，请重新核对" : "已填草稿，待在 TIM 保存";
          q.before = null;
          saveQueue();
        }
        const oldRows = before.table.map(rowSignature);
        const affected = page.table.filter((row) => !isBlankRow(row) && !oldRows.includes(rowSignature(row)));
        page.vm.$nextTick?.(() => flashTimRows(affected));
        if (verification) showPageToast(`已填入本周草稿，共 ${page.total} 小时。请在 TIM 点「保存」。`);
        bump();
        resetTop();
      }
      function verificationFooter() {
        const expired = current.signature !== verification.expected;
        const delayed = Date.now() - verification.at >= 300000;
        const hint = expired ? "页面已变化，当前草稿与填入结果不同。请先核对本周明细。" :
          delayed ? "尚未读到保存结果，请在 TIM 保存后手动核对。" : "工时已填入页面，请在 TIM 手动保存。核对通过前不会跳周。";
        let extra = null;
        if (expired) extra = ["重新预览", "abandonProof"];
        else if (state.undoStack.some((it) => it.key === current.key)) extra = ["撤销本次", "undo"];
        footer("核对保存结果", "verify", expired ? "待核对" : "待保存", hint, "warn", extra);
      }
      function renderResult() {
        const { before, verified, partial } = verification;
        const rows = current.table;
        const expired = verification.expected !== current.signature;
        const title = expired ? "当前页面与上次填入的明细不同" :
          verified ? "本周工时已读回核对" : "已填入草稿，尚未核对保存结果";
        const message = expired ? "可能已刷新或在 TIM 手动编辑。可重新预览，工具不会自动覆盖本周。" :
          verified ? "日期、项目、类型、活动、地点、描述和每日小时均与填写结果一致。" : "请在 TIM 点击「保存」。助手只读回核对，不会替你保存或提交。";
        preview.innerHTML = totalsHtml(before, current.total, "本周合计") + gridHtml(rows, current.end) +
          note(title, message, verified ? "" : "warn") +
          (partial ? note("本周有跳过项", "只核对已应用的明细，跳过的部分请单独确认。", "warn") : "") +
          approvals(rows) + extraInfo(rows);
        renderPoc(rows);
        if (!verified) return verificationFooter();
        const next = nextItem();
        if (historyOpen && next && next.end !== current.end) {
          footer("前往下一周", "nextWeek", partial ? "部分核对" : "已核对", "本周保存已核对。提交请在 TIM 完成。");
        } else {
          footer("完成本次填报", "finish", partial ? "部分核对" : "已核对", "已核对保存结果，尚未提交。请在 TIM 确认后手动提交。");
        }
      }
      async function verify(manual = false) {
        if (!waiting() || checking || busy || !current) return;
        const proof = verification;
        const requested = batch;
        const version = revision;
        checking = true;
        nextCheckAt = Date.now() + 6000;
        if (manual) render();
        let feedback = "";
        try {
          const rows = await fetchWeekRows(proof.id);
          const page = getPage();
          if (!active || verification !== proof || proof.key !== page?.key || version !== revision) return;
          if (proof.expected !== page.signature) {
            stopRun();
            feedback = "本周明细已变化，未标记为已保存。请核对页面或重新预览。";
            return;
          }
          if (pageTableSignature(rows) !== proof.expected) {
            if (manual) feedback = "尚未读到相同明细。请先在 TIM 保存，再核对，无需重复填入。";
            return;
          }
          storeProof({ ...proof, verified: true });
          const q = requested === batch && batch?.weeks.get(proof.end);
          if (q && q.id === proof.id && q.sig === proof.sig) {
            q.status = proof.partial ? "skipped" : "verified";
            q.note = proof.partial ? "已核对已填内容，另有跳过项" : "已保存并核对";
            saveQueue();
          } else if (q) {
            refreshBatch();
          }
          if (proof.partial) stopRun();
          state.systemErrors = [];
          renderSystemErrors();
        } catch (error) {
          if (verification === proof) feedback = `未能核对保存结果。${error.message}`;
        } finally {
          checking = false;
          if (active && proof.key === current?.key && version === revision) {
            if (manual || verification !== proof || feedback) {
              render();
              if (feedback) setStatus(feedback, "warn");
            }
            if (verification?.verified && run) advance();
          }
        }
      }

      function setHistory(value, reload = true) {
        historyOpen = value;
        writeSession(prefix + "history", value);
        root.classList.toggle("two-col", value);
        historyBox.hidden = !value;
        $('[data-menu-action="history"]').textContent = value ? "退出批量修改" : "批量修改工时 / 切换周";
        if (!value) stopRun();
        restoreRect();
        if (reload) {
          if (value) refreshBatch();
          render();
        }
      }
      function jumpToWeek(id, home = false) {
        if (dirty() || waiting() || busy) {
          stopRun();
          setStatus(dirty() ? "请先应用或放弃本周编辑。" : "请先在 TIM 保存并核对，或撤销本次填入后再切换周次。", "warn");
          return;
        }
        if (!id && !home) { stopRun("历史周列表中没有这周，请先在 TIM 打开对应周。"); return; }
        if (!home && current?.id === String(id)) return;
        const path = home ? "/timesheet/current-timesheet" : `/timesheet/settimesheet?timesheetId=${encodeURIComponent(id)}`;
        location.assign(location.origin + path);
      }

      function stopRun(message) {
        run = null;
        writeSession(prefix + "auto", null);
        if (historyOpen && active) renderBatch();
        if (message) setStatus(message, "warn");
      }
      function saveQueue() {
        if (!batch) return;
        const weeks = Array.from(batch.weeks.values()).map(({ end, sig, id, status, note }) => ({ end, sig, id, status, note }));
        writeSession(prefix + "queue", weeks);
      }
      function nextItem() {
        return batch && [...batch.weeks.values()].find((item) => !["verified", "matched", "skipped"].includes(item.status));
      }
      function refreshBatch(restore = false, keepOthers = false) {
        if (!historyOpen || !current || !plan?.weeks.length || !noFieldIssues()) {
          batch = null;
          if (historyOpen) renderBatch();
          return;
        }
        const previous = readSession(prefix + "queue", []);
        const weeks = new Map(plan.weeks.map((week) => {
          const id = sheetId(week.weekEnd);
          const sig = planWeekSig(week);
          const live = batch?.weeks.get(week.weekEnd);
          if (keepOthers && live?.sig === sig && live.id === id && live.status !== "reading") {
            return [week.weekEnd, { ...live, retained: true }];
          }
          const past = previous.find((w) => w.end === week.weekEnd && w.sig === sig && w.id === id);
          const skipped = past?.status === "skipped";
          return [week.weekEnd, {
            end: week.weekEnd, week, id, sig, status: skipped ? "skipped" : "reading",
            note: skipped ? past.note : "核对中…",
          }];
        }));
        const stamp = JSON.stringify([...weeks].map(([end, w]) => [end, w.id, w.sig]));
        const task = { weeks, stamp };
        batch = task;
        if (restore && !folded && readSession(prefix + "auto") === stamp) run = task;
        else if (run || restore) stopRun();
        renderBatch();
        // Each pass owns its own task object. A superseded request cannot update
        // the visible queue, persist progress, or start a write for a new paste.
        mapLimit([...weeks.values()], 3, async (item) => {
          if (!active || batch !== task || item.retained || item.status === "skipped") return;
          try {
            const { id, week, end } = item;
            if (!id) throw new Error("未找到历史周，请在 TIM 手动打开");
            const rows = await fetchWeekRows(id);
            if (!active || batch !== task || item.sig !== planWeekSig(week) || id !== sheetId(end)) return;
            const proof = readSession(verificationKey(JSON.stringify([id, end])));
            const before = pageTableSignature(rows);
            const diff = planWeekChanges(week, rows, id);
            item.before = before;
            if (proof && !proof.verified) {
              item.status = "waiting";
              item.note = "有未核对的草稿";
            } else if (diff.blocked) {
              item.status = "blocked";
              item.note = diff.error;
            } else if (diff.noop && (diff.misses.length || diff.skipped.length)) {
              item.status = "skipped";
              item.note = "已跳过，未核对全部明细";
            } else if (diff.noop) {
              const verified = proof?.verified && proof.sig === item.sig && proof.expected === before;
              item.status = verified ? "verified" : "matched";
              item.note = verified ? "已保存并核对" : "与 TIM 一致";
            } else {
              item.status = "pending";
              item.note = `改 ${diff.changes.length + diff.descChanges.length} 处 · 新增 ${diff.newEntries.length} 行 · 预计 ${diff.expectedTotal} h`;
            }
          } catch (error) {
            item.status = "error";
            item.note = error.message || "未能核对，请重试";
          }
          if (active && batch === task) renderBatch();
        }).then(() => {
          if (!active || batch !== task) return;
          saveQueue();
          renderBatch();
          if (run === task) advance();
        });
      }


      function renderBatch() {
        if (!historyOpen || !current) return;
        fillWeekPick();
        if (!batch) {
          queueEl.innerHTML = note("按周核对", "粘贴带日期的修订表，或从下方选择历史周。");
          return;
        }
        const list = [...batch.weeks.values()];
        const done = list.filter((w) => ["matched", "verified"].includes(w.status)).length;
        const skipped = list.filter((w) => w.status === "skipped").length;
        const reading = list.some((w) => w.status === "reading");
        const cards = list.map((w) => {
          const done = ["matched", "verified"].includes(w.status);
          const stateClass = done ? "saved" : ["error","blocked","waiting"].includes(w.status) ? "warn" : "";
          return `<button type="button" data-week="${esc(w.end)}" class="wizard-chip ${stateClass} ${w.end === focusWeek ? "current" : ""}">
            <strong>${esc(dateRange(w.end, true))}</strong>${current.end === w.end ? "　当前页" : ""}
            <span class="wizard-pre">${esc(w.note)}</span></button>`;
        }).join("");
        const canSkip = batch.weeks.get(focusWeek);
        const skip = canSkip && !["verified","matched","reading","waiting"].includes(canSkip.status) && !run ?
          `<button type="button" data-action="skipWeek">${canSkip.status === "skipped" ? "重新处理本周" : "跳过所选周"}</button>` : "";
        queueEl.innerHTML = `<div class="wizard-head"><strong>核对通过 ${done} / ${list.length} 周</strong>${skipped ? `<span>跳过 ${skipped} 周</span>` : ""}</div>
          ${cards}
          <button type="button" data-autorun="${run ? "stop" : "start"}" ${!run && (reading || busy || !nextItem()) ? "disabled" : ""}>${run ? "停止自动处理" : reading ? "正在核对" : nextItem() ? "开始自动处理" : "本批已处理"}</button>
          <div class="bar">${skip}<button type="button" data-action="reread" ${reading || run || busy ? "disabled" : ""}>重新核对</button></div>
          <p class="muted">仅将无冲突的修订填入页面。每周都要在 TIM 手动保存，读回一致后才会切换。</p>`;
      }
      function focusOnWeek(end) {
        if (busy || !plan?.weeks.some((w) => w.weekEnd === end)) return;
        if (waiting() || dirty()) return setStatus("请先核对本周保存结果或处理未应用的修改。", "warn");
        viewMode = "plan";
        verification = null;
        focusWeek = end;
        expandedTargets.clear();
        bump();
        render();
        resetTop();
      }
      function advance() {
        if (!active || !run || batch !== run || busy || folded) return;
        if (dirty() || viewMode === "rows") return stopRun("已暂停，请先处理本周编辑。");
        if (waiting()) return;
        if ([...batch.weeks.values()].some((w) => w.status === "reading")) return;
        const next = nextItem();
        if (!next) {
          const skip = [...batch.weeks.values()].some((w) => w.status === "skipped");
          stopRun();
          render();
          setStatus(skip ? "已处理其余周，跳过的内容仍需人工核对。" : "各周工时已核对，请在 TIM 确认后提交。", skip ? "warn" : "ok");
          return;
        }
        if (next.status === "error") return stopRun(`核对未完成，${next.note}`);
        if (next.end !== current.end) {
          if (!next.id) return stopRun("未读取到目标周，请先在 TIM 打开对应周。");
          jumpToWeek(next.id);
          return;
        }
        focusOnWeek(next.end);
        if (next.status === "blocked" || action?.diff?.blocked) return stopRun("自动处理已暂停，请先检查冲突并选择对应行。");
        if (next.status !== "pending" || next.before !== current.signature || next.id !== current.id) {
          return stopRun("页面与刚才读回的明细不同，已暂停。请核对本周后再处理。");
        }
        if (action?.kind !== "target" || !noFieldIssues() || !action.diff?.signature) {
          return stopRun("已暂停，请检查本周修订内容。");
        }
        submitAction(run);
      }
      function startRun() {
        if (!batch || busy || run) return;
        if (dirty() || waiting()) return setStatus("请先处理本周编辑或核对保存结果。", "warn");
        if (viewMode !== "plan") setView("plan");
        run = batch;
        if (!writeSession(prefix + "auto", run.stamp)) return stopRun("浏览器无法保留进度，请逐周手动处理。");
        renderBatch();
        advance();
      }
      function skipWeek() {
        if (!batch || waiting() || busy || run || dirty()) return;
        const item = batch.weeks.get(focusWeek);
        if (!item) return;
        const resume = item.status === "skipped";
        item.status = resume ? "pending" : "skipped";
        item.note = resume ? "核对中…" : "人工跳过，未核对";
        saveQueue();
        if (resume) refreshBatch();
        else {
          const next = nextItem();
          if (next) focusOnWeek(next.end);
          renderBatch();
          setStatus("已标记为人工跳过，不计入核对通过。", "warn");
        }
      }


      function redrawKeepingFocus() {
        const el = document.activeElement;
        const id = root.contains(el) && el.id;
        const pos = id && el.selectionStart;
        const scroll = mainCol.scrollTop;
        render();
        if (!id) return;
        const next = document.getElementById(id);
        if (!next || next === el) return;
        next.focus({ preventScroll: true });
        if (pos != null) next.setSelectionRange(pos, pos);
        mainCol.scrollTop = scroll;
      }
      function renderSource() {
        const source = $(".import-box");
        const hide = viewMode !== "plan" || !!verification;
        source.hidden = hide;
        descBar.hidden = hide || fieldBusy || plan?.mode !== "target" || !noFieldIssues();
        if (hide) return;
        const withData = !!(inputText || carry);
        source.classList.toggle("compact", withData);
        $(".clear-link").hidden = !withData;
        $(".start-options").hidden = withData;
        pasteZone.title = "点击读取或按 Ctrl+V 粘贴 Excel 区域";
        if (!withData) {
          pasteZone.innerHTML = "粘贴 Excel 工时 <kbd>Ctrl + V</kbd><small>复制周表或带日期的修订流水，先预览再填入</small>";
        } else {
          const count = plan?.entries?.length || fields?.inspected || 0;
          const rollEnd = current && new Date(weekDays(current.end)[0].getTime() - 86400000);
          pasteZone.textContent = carry ? `沿用上周 · ${rollEnd ? dateRange(isoDate(rollEnd), true) : ""}` :
            fieldBusy ? "正在核对 Excel 字段…" : inputError ? "重新粘贴 Excel" :
            plan?.mode === "empty" ? "Excel · 流水已抵消" :
            plan?.weeks.length ? `Excel 修订 · ${plan.weeks.length} 周　重新粘贴` : `Excel · ${count} 行　重新粘贴`;
        }
        weekBar.innerHTML = !fieldBusy && !historyOpen && plan?.weeks.length > 1 ? plan.weeks.map((week) =>
          `<button type="button" class="${focusWeek === week.weekEnd ? "current" : ""}" data-week="${esc(week.weekEnd)}">${esc(dateRange(week.weekEnd, true))}</button>`).join("") : "";
        if (!descBar.hidden) {
          const count = plan.weeks.reduce((n, week) => n + itemsOf(week).filter((row) => row.originalDescription !== row.description).length, 0);
          descScopeEl.textContent = count ? `全部 ${plan.weeks.length} 周 · 变更 ${count} 项` : "适用于整份流水";
          descBar.classList.toggle("active", count > 0);
        }
      }

      function renderView() {
        poc.replaceChildren();
        if (!current) {
          preview.innerHTML = note("尚未找到工时表", "请在 TIM 打开要填报的周。");
          return footer("等待 TIM 工时表", null, "等待页面", "读取到表格后会自动更新。");
        }
        if (viewMode === "rows") return renderRowsView();
        if (verification) return renderResult();
        if (fieldBusy) {
          preview.innerHTML = note("正在按你的 TIM 清单核对", "检查项目、活动、工时类型和地点。");
          return footer("正在核对…", null, "核对中", "核对完成后可以预览。");
        }
        if (inputError) {
          preview.innerHTML = note("请修正 Excel 数据", inputError, "error");
          return footer("请修正后重新粘贴", null, "待修正", inputError, "error");
        }
        if (!noFieldIssues()) {
          preview.innerHTML = "";
          return footer("请先修正字段", null, "待修正", "请在上方选择有效值，或修改 Excel 后重新粘贴。", "warn");
        }
        if (carry || plan?.mode === "legacy") return renderAppend();
        if (plan?.mode === "empty") {
          preview.innerHTML = note("本批流水已全部抵消", "相同项目、活动、地点、描述和日期的工时合计为零。已保留当前表格。");
          return footer("无需填入", null, "无变动", "没有新增或修改的工时。");
        }
        if (selectedWeek()) return renderTarget(selectedWeek());
        const rows = current.table.filter((row) => !isBlankRow(row));
        preview.innerHTML = rows.length ? totalsHtml(current.total, current.total, "本周已有工时") +
          gridHtml(rows, current.end) + approvals(rows) + extraInfo(rows) : note("本周暂无工时", "填入后请在 TIM 保存。所有提交都由你在 TIM 完成。");
        renderPoc(rows);
        return footer("等待工时数据", null, "等待数据", rows.length ? "直接修改现有工时，可切换到「本周全部行」。" : "粘贴 Excel 或沿用上周，核对后填入本周。");
      }

      function render() {
        if (!active) return;
        const page = getPage();
        if (page?.key !== current?.key) {
          clearEdits();
          carry = null;
          state.systemErrors = [];
          renderSystemErrors();
          expandedTargets.clear();
          duplicateChoices.clear();
          confirmation = "";
          verification = page ? loadProof(page) : null;
          if (plan?.weeks.some((w) => w.weekEnd === page?.end)) focusWeek = page.end;
          if (run && current) stopRun();
        } else if (verification?.verified && verification.expected !== page?.signature) {
          verification = null;
        }
        current = page;
        pageStamp = page ? JSON.stringify([page.key, page.signature]) : "";
        $(".week-date").textContent = dateRange(page?.end);
        $('[data-action="undo"]').disabled = !page || busy || dirty() || !state.undoStack.some((it) => it.key === page.key);
        $('[data-menu-action="reset"]').disabled = !page || dirty() || !state.weekSnapshots.has(page.key);
        for (const btn of viewSwitch.querySelectorAll("button")) {
          btn.setAttribute("aria-pressed", String(btn.dataset.view === viewMode));
          btn.disabled = busy;
        }
        renderSource();
        renderBatch();
        renderView();
      }
      function setView(next) {
        if (next === viewMode || busy) return;
        if (dirty()) return setStatus("请先应用本周编辑，或点「放弃修改」再返回。", "warn");
        stopRun();
        confirmation = "";
        viewMode = next;
        render();
        resetTop();
      }
      function requireCurrent(key) {
        const page = getPage();
        if (!active || !page || key !== actionKey(page)) throw new Error("本周明细或输入已变化，已取消操作。请重新核对预览。");
        return page;
      }
      async function withBusy(work) {
        if (busy || !active) return;
        busy = true;
        fillButton.disabled = true;
        fillButton.textContent = "正在处理…";
        mainCol.inert = true;
        let error = "";
        try { await work(); }
        catch (err) {
          error = err.message || String(err);
          stopRun();
          confirmation = "";
        } finally {
          busy = false;
          mainCol.inert = false;
          render();
          if (error) setStatus(error, "error");
        }
      }

      async function submitAction(auto = null) {
        const chosen = action;
        if (busy || !chosen?.kind || !current) return;
        const { kind, key, diff } = chosen;
        if (key !== actionKey(getPage() || {})) {
          stopRun();
          render();
          setStatus("本周明细已变化，请重新核对后再操作。", "warn");
          return;
        }
        if (kind === "verify") return verify(true);
        if (kind === "finish" || kind === "skip") {
          const skipped = kind === "skip";
          storeProof(null);
          clearInput();
          render();
          setStatus(skipped ? "已跳过重复记录，本周工时未变。" : "本次核对已完成。请记得在 TIM 确认并提交。", "ok");
          return;
        }
        if (kind === "jump") return jumpToWeek(sheetId(focusWeek));
        if (kind === "nextWeek") {
          const next = nextItem();
          if (next) { focusOnWeek(next.end); jumpToWeek(next.id); }
          return;
        }
        if (chosen.ask && !auto) {
          confirmation = diff?.signature || key;
          render();
          return;
        }
        await withBusy(async () => {
          const before = requireCurrent(key);
          const week = kind === "target" ? selectedWeek() : null;
          let result;
          if (kind === "edit") {
            await saveEdits();
            viewMode = "plan";
            if (verification?.verified) verification = null;
          } else if (kind === "append") {
            const snapshot = capturePage();
            const built = await validateAndBuild(chosen.entries, setStatus);
            requireCurrent(key);
            appendRows(built.rows, snapshot, true);
          } else if (kind === "target") {
            const isCurrent = () => active && (!auto || run === auto && batch === auto) && key === actionKey(getPage() || {});
            result = await previewOrApplyPlan(plan, week, { confirm: diff.signature, isCurrent }, setStatus);
            if (!result.applied) throw new Error(result.error || "预览已变化，请再次确认。");
          } else return;
          recordApplied(before, week, result, kind);
          carry = null;
        });
      }
      function restorePrevious(reset) {
        if (busy || dirty() || !current) return;
        if (reset && !window.confirm("恢复为本周第一次操作前的工时？本周的撤销记录也会清空。")) return;
        stopRun();
        const before = getPage();
        try {
          const result = reset ? forceResetWeek() : undo();
          if (result.noSnapshot || result.noop) { render(); setStatus("本周没有需要恢复的修改。"); return; }
          recordApplied(before, null, null, "undo");
          render();
          if (!verification) {
            refreshBatch();
            setStatus(reset ? "已恢复本周初始数据。" : "已撤销本周上次修改。", "ok");
          }
        } catch (err) { setStatus(err.message, "error"); }
      }


      function menu(show) {
        toolsMenu.hidden = !show;
        $('[data-action="more"]').setAttribute("aria-expanded", String(show));
      }
      function addProjects() {
        const codes = parseEngCodeList(engBatchInput.value);
        if (!codes.length) return setEngBatchStatus("请先粘贴项目编号。", "warn");
        const sig = codes.join(",");
        if (pendingEngSignature !== sig) {
          pendingEngSignature = sig;
          return setEngBatchStatus(`识别到 ${codes.length} 个编号，${codes.slice(0, 12).join("、")}${codes.length > 12 ? "…" : ""}。再次点击将调用 TIM 的 Add Engagement，加入项目清单，不会提交工时。`, "warn");
        }
        pendingEngSignature = "";
        withBusy(async () => {
          const result = await batchAddEngagements(codes, (msg) => setEngBatchStatus(msg));
          const parts = [`已加入 ${result.added.length} 个`];
          if (result.failed.length) parts.push(`失败 ${result.failed.length} 个，${result.failed.slice(0, 4).map((item) => item.code + " " + item.msg).join("、")}`);
          if (result.unknown.length) parts.push(`未找到 ${result.unknown.slice(0, 6).join("、")}`);
          setEngBatchStatus(parts.join("。"), result.failed.length || result.unknown.length ? "warn" : "ok");
          if (result.added.length) {
            state.myEng.loadedAt = 0;
            state.cache.engLists.clear();
            if (inputText && !dirty() && !waiting()) await retryCheck();
          }
        });
      }

      listen(root, "click", (event) => {
        const btn = event.target.closest("button");
        if (!btn || btn.disabled) return;
        const name = btn.dataset.action || btn.dataset.menuAction;
        if (name !== "more") menu(false);
        if (btn.dataset.autorun === "stop") return stopRun("已停止批量处理，进度保留在本标签页。");
        if (name === "fold" || name === "expand") return setFolded(name === "fold");
        if (busy) return;
        if (btn.dataset.view) return setView(btn.dataset.view);
        if (btn.dataset.targetAction) return chooseTarget(btn);
        if (btn.dataset.rowAction) return changeRow(btn);
        if (btn.dataset.week) {
          stopRun();
          return focusOnWeek(btn.dataset.week);
        }
        if (btn.dataset.autorun === "start") return startRun();
        if (btn.dataset.sysAction === "showRows") return setView("rows");
        if (btn.dataset.sysAction === "dismiss") { state.systemErrors = []; renderSystemErrors(); render(); return; }
        switch (name) {
          case "more": menu(toolsMenu.hidden); break;
          case "fill": submitAction(); break;
          case "paste": readClipboard(true); break;
          case "keep": pendingPaste = ""; $(".clipboard-choice").hidden = true; render(); break;
          case "replace": receiveText(pendingPaste, true, true); break;
          case "clear": clearInput(); render(); break;
          case "undo": restorePrevious(false); break;
          case "reset": restorePrevious(true); break;
          case "discard": clearEdits(); bump(); render(); break;
          case "abandonProof":
            if (!window.confirm("结束上次核对，按当前页面重新预览？不会更改 TIM 表格或提交工时。")) break;
            stopRun();
            storeProof(null);
            bump();
            refreshBatch();
            render();
            break;
          case "rollforward": withBusy(beginCarry); break;
          case "clearRule": descFromEl.value = descToEl.value = ""; applyRule(); break;
          case "reloadOptions":
            seenLookups.clear();
            rowLookupState.failed.clear();
            rowLookupState.lastEngLoad = 0;
            state.myEng.loadedAt = 0;
            state.myEng.byCode.clear();
            state.cache.lookups.clear();
            render();
            break;
          case "history": setHistory(!historyOpen); break;
          case "histJump": stopRun(); jumpToWeek(weekPickEl.value); break;
          case "histHome": stopRun(); jumpToWeek("", true); break;
          case "reread": refreshBatch(); break;
          case "skipWeek": skipWeek(); break;
          case "engBatch":
            engBatchBox.hidden = !engBatchBox.hidden;
            pendingEngSignature = "";
            if (!engBatchBox.hidden) { resetTop(); engBatchInput.focus(); }
            break;
          case "engClear": engBatchInput.value = pendingEngSignature = ""; setEngBatchStatus(""); break;
          case "engAdd": addProjects(); break;
          case "tutorial": tutorial.hidden = false; $('[data-action="tutorialClose"]').focus(); break;
          case "tutorialClose": tutorial.hidden = true; $('[data-action="more"]').focus(); break;
          case "update": checkUpdate(); break;
          case "template":
            withBusy(() => downloadExcelTemplate((msg) => setStatus(msg)));
            break;
        }
      });

      listen(root, "change", (event) => {
        const el = event.target;
        if (busy) return;
        if (el.matches("select[data-target-field], [data-conflict]")) return chooseTarget(el);
        if (el.matches("select[data-row-field]")) return changeRow(el);
        if (el === descModeEl) return applyRule();
        if (el.matches("[data-action=autoClip]")) {
          autoClip = el.checked;
          writeSession(prefix + "autoClip", autoClip);
          return;
        }
        if (el.matches("[data-duplicate]")) {
          const id = Number(el.dataset.duplicate);
          if (el.checked) duplicateChoices.add(id);
          else duplicateChoices.delete(id);
        } else if (carry && el.matches("input[type=checkbox][data-copy-index], [data-copy-hours]")) {
          if (el.matches("[data-copy-hours]")) carry.includeHours = el.checked;
          else if (el.checked) carry.selected.add(Number(el.dataset.copyIndex));
          else carry.selected.delete(Number(el.dataset.copyIndex));
          duplicateChoices.clear();
        } else return;
        bump();
        render();
      });
      const onEditorInput = (event) => {
        const el = event.target;
        if (busy || event.isComposing || !el.isConnected) return;
        if (el === engBatchInput) { pendingEngSignature = ""; return; }
        if (!el.matches("input")) return;
        if (el === descFromEl || el === descToEl) return scheduleRule();
        if (el.dataset.rowField) changeRow(el);
        if (el.dataset.targetField) chooseTarget(el);
        if (el.dataset.copyField && carry) {
          carry.hours[Number(el.dataset.copyIndex)][el.dataset.copyField] = el.value;
          duplicateChoices.clear();
          bump();
          redrawKeepingFocus();
        }
      };
      listen(root, "input", onEditorInput);
      listen(root, "compositionend", onEditorInput);
      listen(root, "toggle", ({ target }) => {
        const key = target.dataset?.detail;
        if (!target.isConnected || !key) return;
        if (target.open) openDetails.add(key); else openDetails.delete(key);
      }, true);
      listen(document, "pointerdown", (e) => {
        if (!e.target.closest("#bom-smart-fill-panel .tools")) menu(false);
      }, true);
      listen(document, "keydown", (e) => {
        if (e.key !== "Escape") return;
        if (!tutorial.hidden) tutorial.hidden = true;
        menu(false);
      });
      listen(document, "paste", (event) => {
        if (folded || !tutorial.hidden || event.target.closest?.("input, textarea, [contenteditable=true], select")) return;
        const text = event.clipboardData?.getData("text/plain") || "";
        if (!pasteZone.contains(event.target) && !canReadSheet(text)) return;
        event.preventDefault();
        receiveText(text, true);
      }, true);
      listen(pasteZone, "dragover", (e) => e.preventDefault());
      listen(pasteZone, "drop", (e) => { e.preventDefault(); receiveText(e.dataTransfer.getData("text/plain"), true); });
      listen(window, "focus", () => readClipboard());
      listen(document, "visibilitychange", () => readClipboard());

      function observePage() {
        if (!active || busy) return;
        const page = getPage();
        const stamp = page ? JSON.stringify([page.key, page.signature]) : "";
        if (stamp !== pageStamp) {
          const changedWeek = page?.key !== current?.key;
          if (changedWeek && run) stopRun();
          render();
          if (changedWeek && page && inputText && !fieldBusy) importText(inputText, true);
          else if (changedWeek && page) refreshBatch(true);
        }
        if (waiting() && !dirty() && !checking && current && Date.now() >= nextCheckAt) {
          if (Date.now() - verification.at < 300000) verify();
          else if (nextCheckAt !== Infinity) {
            nextCheckAt = Infinity;
            if (run) stopRun();
            render();
          }
        }
      }

      loadDescRule();
      $('[data-action="autoClip"]').checked = autoClip;
      root.classList.toggle("folded", folded);
      installSystemErrorHooks();
      setHistory(historyOpen, false);
      render();
      const previousInput = readText();
      if (previousInput) {
        lastClipboardText = previousInput;
        if (current) importText(previousInput, true);
        else inputText = previousInput;
      }
      const pageTimer = setInterval(observePage, 1100);
      const clipTimer = setInterval(() => readClipboard(), 2400);
      return {
        root,
        simulateSystemError: (msg) => noteSystemError(msg || "字段不允许写入", "手动模拟"),
        destroy() {
          active = false;
          events.abort();
          clearInterval(pageTimer);
          clearInterval(clipTimer);
          clearInterval(updatePollTimer);
          clearTimeout(descRuleTimer);
          clearTimeout(showPageToast.timer);
          document.getElementById("bom-copilot-toast")?.remove();
          window.removeEventListener("timcopilot:notices", noticesHandler);
          uninstallSystemErrorHooks();
          root.remove();
        },
      };
    }


function destroy() {
  try { window.__bomSmartFillPanel?.destroy?.(); } catch {}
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
