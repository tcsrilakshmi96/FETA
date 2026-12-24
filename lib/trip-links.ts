// Links out for a trip's stays (testers, 23 Dec 2026: "when it's suggesting
// stays it should have a link to check out the place also price"). Feta
// never shows or promises a price: "Check prices" opens Google Hotels for
// that stay, with the nights they'll be there and how many are going when
// Feta knows them. Built on the phone, ₹0.

type TripLike = { start_date: string | null; who: string | null; cities: { nights: number }[] };

// The nights at one stop: from the trip's start plus the nights before it.
// A trip with no dates (or dates already past) gets none.
export function stayDates(trip: TripLike, index: number, today: string): { checkin: string; checkout: string } | null {
  if (!trip.start_date || !/^\d{4}-\d{2}-\d{2}$/.test(trip.start_date) || trip.start_date < today || !trip.cities[index]) return null;
  const day = (n: number) => {
    const d = new Date(`${trip.start_date}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const before = trip.cities.slice(0, index).reduce((n, c) => n + c.nights, 0);
  return { checkin: day(before), checkout: day(before + trip.cities[index].nights) };
}

// How many adults, only when the trip says so (one alone, two as a couple);
// for friends, family or kids, Google Hotels asks.
export function stayGuests(who: string | null): number | null {
  return who === "solo" ? 1 : who === "partner" ? 2 : null;
}

export function hotelPricesLink(stay: string, place: string, dates: { checkin: string; checkout: string } | null, adults: number | null): string {
  const q = new URLSearchParams({ q: `${stay}, ${place}` });
  if (dates) {
    q.set("checkin", dates.checkin);
    q.set("checkout", dates.checkout);
  }
  if (adults) q.set("adults", String(adults));
  return `https://www.google.com/travel/hotels?${q.toString()}`;
}

// "12–14 Mar" for the link's label.
export function shortDates(dates: { checkin: string; checkout: string }): string {
  const f = (iso: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "UTC" }).format(new Date(`${iso}T12:00:00Z`));
  return dates.checkin.slice(0, 7) === dates.checkout.slice(0, 7) ? `${f(dates.checkin, { day: "numeric" })}–${f(dates.checkout, { day: "numeric", month: "short" })}` : `${f(dates.checkin, { day: "numeric", month: "short" })}–${f(dates.checkout, { day: "numeric", month: "short" })}`;
}
