(() => {
  const get = (id) => document.getElementById(id);

  async function postJson(url, body) {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.success) {
      const details = payload.errors?.map(({ msg }) => msg).filter(Boolean).join(". ");
      const error = new Error(details || payload.message || payload.error || "Please try again.");
      error.status = response.status;
      throw error;
    }
    return payload.data;
  }

  function bindSubmission(form, button, pendingMessage, alert, submit) {
    const buttonLabel = button.textContent;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (button.disabled) return;

      alert.hidden = true;
      const values = Object.fromEntries(new FormData(form));
      button.disabled = true;
      button.textContent = pendingMessage;
      try {
        await submit(values);
      } catch (error) {
        (alert.querySelector("span") || alert).textContent = error instanceof TypeError
          ? "Check your connection and try again."
          : error.message;
        alert.hidden = false;
        button.disabled = false;
        button.textContent = buttonLabel;
      }
    });
  }

  document.querySelectorAll("[data-password-toggle]").forEach((button) => {
    const field = get(button.dataset.passwordToggle);
    button.addEventListener("click", () => {
      const reveal = field.type === "password";
      const label = field.id === "confirmPassword" ? "password confirmation" : "password";
      field.type = reveal ? "text" : "password";
      button.textContent = reveal ? "Hide" : "Show";
      button.setAttribute("aria-label", `${reveal ? "Hide" : "Show"} ${label}`);
      button.setAttribute("aria-pressed", String(reveal));
    });
  });

  const login = get("loginForm");
  if (login) {
    bindSubmission(login, get("loginButton"), "Signing in…", get("errorAlert"), async (values) => {
      const { user, redirectUrl } = await postJson("/api/auth/login", {
        ...values,
        email: values.email.trim(),
        rememberMe: values.rememberMe === "true",
      });
      if (user) {
        try {
          localStorage.setItem("user", JSON.stringify(user));
        } catch {
          // The session cookie is sufficient when browser storage is unavailable.
        }
      }
      location.assign(redirectUrl || "/");
    });
  }

  function meetsPasswordPolicy(password) {
    return password.length >= 8 && /[a-z]/.test(password) && /[A-Z]/.test(password) && /\d/.test(password);
  }

  const register = get("registerForm");
  if (register) {
    const password = get("password");
    const confirmation = get("confirmPassword");
    const feedback = get("passwordStrength");
    const updatePasswordFeedback = () => {
      const message = password.value && meetsPasswordPolicy(password.value) ? "Password meets the requirements." : "";
      feedback.hidden = !message;
      if (feedback.textContent !== message) feedback.textContent = message;
      confirmation.setCustomValidity(confirmation.value && password.value !== confirmation.value ? "Passwords do not match." : "");
    };
    password.addEventListener("input", updatePasswordFeedback);
    confirmation.addEventListener("input", updatePasswordFeedback);

    bindSubmission(register, get("registerButton"), "Creating account…", get("errorAlert"), async (values) => {
      const { confirmPassword, ...account } = values;
      if (account.password !== confirmPassword) throw new Error("Passwords do not match.");
      if (!meetsPasswordPolicy(account.password)) {
        throw new Error("Use at least 8 characters with uppercase, lowercase, and a number.");
      }
      account.email = account.email.trim();
      await postJson("/api/auth/register", account);
      const loginQuery = new URLSearchParams({ email: account.email });
      location.assign(register.dataset.checkoutPath || `/login?${loginQuery}`);
    });
  }

  const checkout = get("paymentForm");
  if (checkout) {
    const seatInput = get("seatCount");
    const down = get("seatsDown");
    const up = get("seatsUp");
    const registerLink = get("checkoutRegister");
    const subtotal = get("summarySubtotal");
    const summarySeats = get("summarySeats");
    const unitAmount = Number(checkout.dataset.unitAmount);
    const maxSeats = Number(seatInput.max);
    const amountFormat = unitAmount > 0
      ? new Intl.NumberFormat("en-US", { style: "currency", currency: checkout.dataset.currency })
      : null;
    const checkoutQuery = (seats) => new URLSearchParams({ next: "/payment", seats });
    const updateCheckout = () => {
      const seats = seatInput.valueAsNumber;
      const valid = seatInput.validity.valid;
      down.disabled = !valid || seats <= 1;
      up.disabled = !valid || seats >= maxSeats;
      summarySeats.textContent = valid ? `${seats} ${seats === 1 ? "seat" : "seats"}` : "Enter a seat count";
      subtotal.textContent = valid && amountFormat ? amountFormat.format(unitAmount * seats / 100) : "—";
      if (registerLink) registerLink.href = `/register?${checkoutQuery(valid ? seats : 1)}`;
    };
    down.addEventListener("click", () => {
      seatInput.stepDown();
      updateCheckout();
    });
    up.addEventListener("click", () => {
      seatInput.stepUp();
      updateCheckout();
    });
    seatInput.addEventListener("input", updateCheckout);
    updateCheckout();

    if (checkout.dataset.authenticated === "true") {
      bindSubmission(checkout, get("checkoutButton"), "Opening Stripe…", get("paymentAlert"), async ({ plan, seats }) => {
        try {
          const data = await postJson("/api/payments/checkout-session", { plan, seats: Number(seats) });
          if (!data?.url || new URL(data.url).protocol !== "https:") {
            throw new Error("Stripe could not open checkout. Please try again.");
          }
          location.assign(data.url);
        } catch (error) {
          if (error.status !== 401) throw error;
          location.assign(`/login?${checkoutQuery(seats)}`);
        }
      });
    }
  }
})();
