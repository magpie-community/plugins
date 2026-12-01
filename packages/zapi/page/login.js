const form = document.querySelector("#login-form");
const status = document.querySelector("#status");
const button = document.querySelector("#submit");
let temporaryToken = "";
form.addEventListener("submit", async event => {
  event.preventDefault();
  button.disabled = true;
  status.textContent = temporaryToken ? "正在核验验证码…" : "正在登录并同步模型，可能需要数十秒…";
  try {
    const inputs = temporaryToken
      ? { temporary_token: temporaryToken, code: document.querySelector("#code").value }
      : { email: document.querySelector("#email").value.trim(), password: document.querySelector("#password").value };
    const response = await fetch("authenticate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(inputs) });
    inputs.password = "";
    const data = await response.json();
    document.querySelector("#password").value = "";
    if (!response.ok) throw new Error(data.error || "登录失败");
    if (data.twoFactor) {
      temporaryToken = data.temporary_token;
      document.querySelector("#credentials").hidden = true;
      document.querySelector("#email").required = false;
      document.querySelector("#password").required = false;
      document.querySelector("#two-factor").hidden = false;
      document.querySelector("#code").required = true;
      document.querySelector("#code").focus();
      status.textContent = "请输入你自己的两步验证码。";
      button.textContent = "验证并同步";
      button.disabled = false;
      return;
    }
    temporaryToken = "";
    form.reset();
    form.querySelectorAll("input").forEach(input => input.disabled = true);
    status.classList.add("success");
    status.textContent = data.message;
    button.textContent = "已安全连接";
    return;
  } catch (error) { status.textContent = error.message || "连接失败，请重试。"; }
  button.disabled = false;
});
