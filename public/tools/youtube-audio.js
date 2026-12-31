// 유튜브 음원 추출. 서버에 작업을 맡기고 끝날 때까지 상태를 물은 뒤 결과를 받아 온다
const JOBS = "/tools/youtube-audio/jobs";
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const lost = () => new Error("연결이 끊겼습니다. 다시 시도해 주세요.");

async function ask(url, init) {
  const res = await fetch(url, { ...init, headers: { accept: "application/json", ...init?.headers } }).catch(() => null);
  if (!res) throw Object.assign(lost(), { retry: true });
  if (!res.ok) throw Object.assign(new Error((await res.json().catch(() => null))?.error ?? "처리하지 못했습니다. 잠시 뒤에 다시 시도해 주세요."), { status: res.status });
  return res;
}

export async function convert(file, options, report) {
  const csrf = document.querySelector("form.tool").dataset.csrf;
  const { id } = await (await ask(JOBS, { method: "POST", headers: { "content-type": "application/json", "x-csrf-token": csrf }, body: JSON.stringify({ link: file.name, ...options }) })).json();
  // 화면을 닫거나 다른 화면으로 가면 서버의 작업도 멈춘다
  const leave = () => void fetch(`${JOBS}/${id}`, { method: "DELETE", headers: { "x-csrf-token": csrf }, keepalive: true }).catch(() => {});
  addEventListener("pagehide", leave);
  try {
    return await finish(id, report);
  } finally {
    removeEventListener("pagehide", leave);
  }
}

async function finish(id, report) {
  let job;
  for (let misses = 0; job?.state !== "done"; ) {
    await wait(1000);
    try {
      job = await (await ask(`${JOBS}/${id}`)).json();
      misses = 0;
    } catch (e) {
      // 휴대폰에서 잠깐 끊긴 것은 넘어간다
      if (!e.retry || ++misses > 5) throw e;
      continue;
    }
    report(job.state === "waiting" ? "영상 확인" : job.percent === null ? "음원 만들기" : job.state === "done" ? "받는 중" : `${job.percent}%`);
  }
  const res = await ask(`${JOBS}/${id}/file`);
  const blob = await res.blob().catch(() => {
    throw lost();
  });
  // 파일 이름에 쓸 수 없는 글자를 바꾼다
  const name = job.title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim().slice(0, 120) || "음원";
  return { blob, ext: res.headers.get("x-tool-ext"), name, info: "", warn: "" };
}
