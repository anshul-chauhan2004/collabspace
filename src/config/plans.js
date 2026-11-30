const FREE_TEAM_LIMIT = 3;

const proPlan = {
  name: "CollabSpace Pro",
  description: "Unlimited teams with team chat, task boards, and My Work.",
  currency: process.env.STRIPE_CURRENCY || "usd",
  unitAmount: Number.parseInt(process.env.STRIPE_PRO_UNIT_AMOUNT || "5900", 10),
  interval: "month",
  defaultSeats: Number.parseInt(process.env.STRIPE_PRO_DEFAULT_SEATS || "5", 10),
  maxSeats: Number.parseInt(process.env.STRIPE_PRO_MAX_SEATS || "500", 10),
  features: ["unlimited-teams", "automation", "priority-support"],
};

const proSeatLimit = Math.max(1, proPlan.maxSeats || 1);

function checkoutSeats(value) {
  if (typeof value !== "string" && typeof value !== "number") return 1;
  const seats = Number(value);
  return Number.isInteger(seats) && seats > 0 ? Math.min(seats, proSeatLimit) : 1;
}

function checkoutReturn(next, seats) {
  return next === "/payment" ? `/payment?seats=${checkoutSeats(seats)}` : null;
}

function formatProPrice() {
  if (!Number.isFinite(proPlan.unitAmount) || proPlan.unitAmount <= 0) return null;

  const currency = proPlan.currency.toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return null;

  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: proPlan.unitAmount % 100 === 0 ? 0 : 2,
  }).format(proPlan.unitAmount / 100);
}

module.exports = { FREE_TEAM_LIMIT, proPlan, proSeatLimit, checkoutSeats, checkoutReturn, formatProPrice };
