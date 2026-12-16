// Replace only in the private project. The API credential is created in UserProperties.
const BOOK_ID = "__BOOK_ID__";
const API = "__SUPABASE_URL__/rest/v1/rpc/practice_report";
const PUBLIC_KEY = "__PUBLISHABLE_KEY__";
const TARGETS = [
  "英作文_日別実績",
  "英作文_週別実績",
  "英作文_単元別進捗",
  "英作文_問題別進捗",
  "英作文_復習予定",
  "英作文_同期状況",
  "英作文_習熟推移",
];
const SHEET_IDS = [
  1836141001, 1836141002, 1836141003, 1836141004, 1836141005, 1836141006,
  1836141007,
];

function install() {
  const props = PropertiesService.getUserProperties();
  if (!props.getProperty("reader")) {
    const key = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, "");
    props.setProperty("reader", key);
  }
  if (
    !ScriptApp.getProjectTriggers().some(
      (t) => t.getHandlerFunction() === "syncStudy",
    )
  ) {
    ScriptApp.newTrigger("syncStudy").timeBased().everyHours(1).create();
  }
  syncStudy();
}
function nowJST_() {
  return Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy-MM-dd HH:mm:ss");
}
function update_(i, rows, start = 0) {
  const sheetId = SHEET_IDS[i];
  if (!sheetId || !rows.length || rows.some((r) => r.length !== rows[0].length))
    throw Error("write guard");
  return {
    updateCells: {
      start: { sheetId, rowIndex: start, columnIndex: 0 },
      fields: "userEnteredValue",
      rows: rows.map((row) => ({
        values: row.map((v) =>
          v === ""
            ? {}
            : {
                userEnteredValue:
                  typeof v === "number"
                    ? { numberValue: v }
                    : { stringValue: String(v) },
              },
        ),
      })),
    },
  };
}
function batch_(requests) {
  Sheets.Spreadsheets.batchUpdate({ requests }, BOOK_ID);
}
function syncStudy() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  let ready = false,
    stage = "構成確認";
  const attempt = nowJST_();
  try {
    const sheets = Sheets.Spreadsheets.get(BOOK_ID, {
      fields: "sheets(properties(sheetId,title,gridProperties))",
    }).sheets.map((s) => s.properties);
    const targets = SHEET_IDS.map((id, i) =>
      sheets.find((s) => s.sheetId === id && s.title === TARGETS[i]),
    );
    if (!targets.every(Boolean)) throw Error("sheet id mismatch");
    ready = true;
    const props = PropertiesService.getUserProperties(),
      key = props.getProperty("reader");
    if (!key) throw Error("run install");
    stage = "実績取得";
    const response = UrlFetchApp.fetch(API, {
      method: "post",
      payload: "{}",
      contentType: "application/json",
      headers: { apikey: PUBLIC_KEY, "x-report-key": key },
      muteHttpExceptions: true,
      followRedirects: false,
    });
    if (response.getResponseCode() === 401 && !props.getProperty("linked")) {
      const digest = Utilities.computeDigest(
        Utilities.DigestAlgorithm.SHA_256,
        key,
      )
        .map((n) => ("0" + (n & 255).toString(16)).slice(-2))
        .join("");
      batch_([
        update_(5, [["状態", "接続承認待ち"]], 1),
        update_(5, [["最終試行 JST", attempt]], 3),
        update_(5, [["登録用ハッシュ", digest]], 8),
      ]);
      if (
        !ScriptApp.getProjectTriggers().some(
          (t) => t.getHandlerFunction() === "checkLink",
        )
      ) {
        props.setProperty("until", String(Date.now() + 30 * 60000));
        ScriptApp.newTrigger("checkLink").timeBased().everyMinutes(1).create();
      }
      return;
    }
    if (response.getResponseCode() !== 200) throw Error("access");
    const src = JSON.parse(response.getContentText());
    stage = "集計";
    const tables = buildReport(src);
    if (
      tables[0].slice(1).reduce((n, r) => n + r[3], 0) !== src.h.length ||
      tables[3].length !== src.q.length + 1
    )
      throw Error("count mismatch");
    const summary = [
      ["同期管理", "値"],
      ["状態", "正常"],
      ["最終成功 JST", nowJST_()],
      ["最終試行 JST", attempt],
      ["取得回答数", src.h.length],
      ["取得問題数", src.q.length],
      ["運用", "学習ログへの転記禁止"],
      ["未計測", "空欄は0分とみなさない"],
      ["定期実行", "毎時・過去分も再集計"],
    ];
    tables.splice(5, 0, summary);
    stage = "シート更新";
    const requests = [];
    tables.forEach((rows, i) => {
      const { sheetId, gridProperties: g } = targets[i];
      if (rows.length > g.rowCount)
        requests.push({
          appendDimension: {
            sheetId,
            dimension: "ROWS",
            length: rows.length - g.rowCount,
          },
        });
      if (rows[0].length > g.columnCount) throw Error("unexpected layout");
      // Clear only generated values on pinned sheets, in the same atomic request.
      requests.push(
        {
          repeatCell: {
            range: {
              sheetId,
              startColumnIndex: 0,
              endColumnIndex: rows[0].length,
            },
            fields: "userEnteredValue",
            cell: {},
          },
        },
        update_(i, rows),
      );
    });
    batch_(requests);
    props.setProperty("linked", "yes");
    stopCheck_();
  } catch (e) {
    if (ready)
      batch_([
        update_(5, [["状態", "エラー・" + stage]], 1),
        update_(5, [["最終試行 JST", attempt]], 3),
      ]);
    throw Error("学習同期失敗・" + stage);
  } finally {
    lock.releaseLock();
  }
}
function stopCheck_() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === "checkLink")
    .forEach((t) => ScriptApp.deleteTrigger(t));
}
function checkLink() {
  const props = PropertiesService.getUserProperties();
  if (
    props.getProperty("linked") ||
    Date.now() > Number(props.getProperty("until"))
  )
    return stopCheck_();
  syncStudy();
}
