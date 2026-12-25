// 열린 메뉴는 바깥을 누르거나 Esc 로 닫는다
const pops = () => document.querySelectorAll("details.pop[open]");
document.addEventListener("click", (e) => pops().forEach((d) => d.contains(e.target) || (d.open = false)));
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  pops().forEach((d) => {
    d.open = false;
    d.querySelector("summary").focus();
  });
});
