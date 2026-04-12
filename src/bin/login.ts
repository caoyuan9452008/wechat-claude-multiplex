#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { exec } from "node:child_process";
import QRCode from "qrcode";
import { ilinkAccountFile, dataDir } from "../router/paths.js";
import { addAllowedSender, ensureDataDir } from "../util/config.js";
import { DEFAULT_BASE_URL, type IlinkAccount } from "../channel/ilink-types.js";

const BOT_TYPE = "3";
const QR_LONG_POLL_TIMEOUT_MS = 35_000;
const MAX_QR_REFRESH = 3;
const OVERALL_TIMEOUT_MS = 480_000;

interface QRCodeResponse {
  qrcode: string;
  qrcode_img_content: string;
}

interface StatusResponse {
  status: "wait" | "scaned" | "confirmed" | "expired";
  bot_token?: string;
  ilink_bot_id?: string;
  baseurl?: string;
  ilink_user_id?: string;
}

function openFile(filePath: string): void {
  let cmd: string;
  if (process.platform === "darwin") {
    cmd = `open ${JSON.stringify(filePath)}`;
  } else if (process.platform === "win32") {
    // Use cmd /c start "" <path> to open with default viewer on Windows
    cmd = `cmd /c start "" ${JSON.stringify(filePath)}`;
  } else {
    cmd = `xdg-open ${JSON.stringify(filePath)}`;
  }
  exec(cmd, () => {
    /* best effort, ignore errors */
  });
}

async function fetchQRCode(): Promise<QRCodeResponse> {
  const url = new URL(
    `ilink/bot/get_bot_qrcode?bot_type=${encodeURIComponent(BOT_TYPE)}`,
    `${DEFAULT_BASE_URL}/`
  );
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const res = await fetch(url.toString(), { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) {
      const body = await res.text().catch(() => "(unreadable)");
      throw new Error(`fetchQRCode ${res.status}: ${body}`);
    }
    return (await res.json()) as QRCodeResponse;
  } finally {
    clearTimeout(timer);
  }
}

async function pollQRStatus(qrcode: string): Promise<StatusResponse> {
  const url = new URL(
    `ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`,
    `${DEFAULT_BASE_URL}/`
  );
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), QR_LONG_POLL_TIMEOUT_MS);
  try {
    const res = await fetch(url.toString(), {
      headers: { "iLink-App-ClientVersion": "1" },
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      throw new Error(`pollQRStatus ${res.status}`);
    }
    const body = (await res.json()) as StatusResponse;
    return body;
  } catch (err) {
    clearTimeout(timer);
    if (err instanceof Error && err.name === "AbortError") {
      return { status: "wait" };
    }
    throw err;
  }
}

async function displayQR(qr: QRCodeResponse, imagePath: string): Promise<void> {
  // Terminal ANSI display
  try {
    const terminalQR = await QRCode.toString(qr.qrcode_img_content, {
      type: "terminal",
      small: true,
    });
    process.stderr.write("\n请用微信扫描以下二维码登录:\n\n");
    process.stderr.write(terminalQR);
    process.stderr.write("\n");
  } catch {
    process.stderr.write(
      `\n无法渲染终端二维码，请手动访问: ${qr.qrcode_img_content}\n`
    );
  }

  // PNG to tmp + open
  try {
    await QRCode.toFile(imagePath, qr.qrcode_img_content, {
      width: 400,
      margin: 2,
    });
    openFile(imagePath);
    process.stderr.write(`二维码图片已保存并打开: ${imagePath}\n`);
  } catch {
    /* best effort */
  }
}

async function runLogin(): Promise<IlinkAccount> {
  const qrImagePath = path.join(dataDir(), "qr-login.png");
  fs.mkdirSync(path.dirname(qrImagePath), { recursive: true });

  let qr = await fetchQRCode();
  await displayQR(qr, qrImagePath);

  const deadline = Date.now() + OVERALL_TIMEOUT_MS;
  let refreshCount = 0;
  let scannedNoticeShown = false;

  while (Date.now() < deadline) {
    const status = await pollQRStatus(qr.qrcode);

    switch (status.status) {
      case "wait":
        break;

      case "scaned":
        if (!scannedNoticeShown) {
          process.stderr.write("\n✓ 已扫码，请在微信中确认...\n");
          scannedNoticeShown = true;
        }
        break;

      case "expired":
        refreshCount += 1;
        if (refreshCount > MAX_QR_REFRESH) {
          throw new Error("登录超时：二维码多次过期，请重新开始。");
        }
        process.stderr.write(
          `\n二维码已过期，正在刷新... (${refreshCount}/${MAX_QR_REFRESH})\n`
        );
        qr = await fetchQRCode();
        scannedNoticeShown = false;
        await displayQR(qr, qrImagePath);
        break;

      case "confirmed": {
        if (
          !status.bot_token ||
          !status.ilink_bot_id ||
          !status.baseurl ||
          !status.ilink_user_id
        ) {
          throw new Error(
            "登录失败：服务器未返回完整凭证（bot_token/ilink_bot_id/baseurl/ilink_user_id）"
          );
        }
        // Clean up QR image
        try {
          fs.unlinkSync(qrImagePath);
        } catch {
          /* ignore */
        }
        return {
          token: status.bot_token,
          baseUrl: status.baseurl,
          accountId: status.ilink_bot_id,
          userId: status.ilink_user_id,
          syncBuf: "",
          getUpdatesBuf: "",
          contextTokens: {},
          savedAt: new Date().toISOString(),
        };
      }
    }
  }

  throw new Error("登录超时。");
}

function saveAccount(account: IlinkAccount): void {
  const file = ilinkAccountFile();
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(account, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* best effort on Windows */
  }
}

async function main(): Promise<void> {
  ensureDataDir();
  process.stderr.write("开始 ccwm 登录流程...\n");

  const account = await runLogin();
  saveAccount(account);
  addAllowedSender(account.userId);

  process.stderr.write(`\n✅ 登录成功！\n`);
  process.stderr.write(`   accountId: ${account.accountId}\n`);
  process.stderr.write(`   userId:    ${account.userId}\n`);
  process.stderr.write(`   baseUrl:   ${account.baseUrl}\n`);
  process.stderr.write(`   凭证已写入: ${ilinkAccountFile()}\n`);
  process.stderr.write(
    `   已将 owner userId 加入 ~/.ccwm/config.json 的 allowedSenders 白名单\n`
  );
}

void main().catch((err) => {
  process.stderr.write(
    `\n❌ 登录失败: ${err instanceof Error ? err.message : String(err)}\n`
  );
  process.exit(1);
});
