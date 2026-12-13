# 2027《华府春晚》online seat booking: setup

The ticket page is hosted for free on GitHub Pages. Every booking is written to a Google Sheet by a small Google Apps Script, and every visitor sees the same live seat status. Buyers choose how to pay: **PayPal, 现金 cash, 支票 check or 其它 other**.

- **PayPal:** the buyer pays on the page through PayPal, to Ticket@cccaa.org. When PayPal confirms the payment, the order turns 已付款 (paid), the seats are sold, and a confirmation email with e-tickets goes out. An order whose PayPal payment isn't finished shows as 待付款 (awaiting payment). Its seats are held for 30 minutes, then released.
- **Cash, check or other:** the order is 已预订 (booked) and the seats are held. The buyer is told to wait for the ticket team or call 余本智 202-271-2310. When the team collects payment, they change the row to 已付款. Changing a row to 已取消 (cancelled) puts its seats back on sale.

Files:
- `index.html`: the ticket page (seat map, seat picking, booking form, e-tickets)
- `apps-script/Code.gs`: the Google Sheet backend

## 1. Create the Sheet and backend (about 10 minutes)

1. Go to https://script.google.com and click **New project**. Name it "华府春晚 售票".
2. Replace everything in `Code.gs` with the contents of `apps-script/Code.gs`.
3. Check `CONFIG` at the top:
   - `PAGE_URL`: your GitHub Pages address (already set to `https://jmu8888.github.io/2027-gala-tickets/`).
   - `PAY_NOTE`: what the confirmation email says about paying, for example your Zelle details.
   - `SEND_EMAIL`: set to `false` if you don't want confirmation emails.
4. Pick `setup` in the function dropdown and click **Run**. Approve the permission prompt: choose your account, then **Advanced → Go to project (unsafe) → Allow**. Every personal script shows this warning. The log prints the link to the new Sheet, "2027华府春晚 售票记录".
5. Click **Deploy → New deployment**, click the gear icon, and choose **Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone** (not "Anyone with Google account")
   - Click **Deploy** and copy the **Web app URL** (it ends in `/exec`).

If you change the code later, use **Deploy → Manage deployments → pencil → Version: New version → Deploy**. That keeps the same URL.

## 2. Connect the page

In `index.html`, find this line near the top of the script:

```js
const API='';
```

Paste the Web app URL between the quotes, then commit. While `API` is blank, the page runs as an offline demo with sample sold seats.

## 3. Turn on GitHub Pages

1. In the repo **jmu8888/2027-gala-tickets**, go to **Settings → General → Danger Zone → Change visibility → Public**. GitHub Pages is free only for public repos. The page holds no private data, because bookings live in your Sheet.
2. Go to **Settings → Pages → Build and deployment**. Set Source to **Deploy from a branch**, Branch to **main**, folder **/ (root)**, then click **Save**.
3. After about a minute the site is live at **https://jmu8888.github.io/2027-gala-tickets/**. Share that link, or put it in a QR code on posters and in WeChat.

## Turn on PayPal payments (about 10 minutes)

Until these keys are set, PayPal works the manual way. The buyer is shown Ticket@cccaa.org and asked to send payment with the order number in the note, the order is 已预订, and the ticket team checks it by hand.

1. Ticket@cccaa.org has to be a **PayPal Business** account. If it's a personal account, upgrade it for free in PayPal under Settings → Account type.
2. Sign in to https://developer.paypal.com with Ticket@cccaa.org. Go to **Apps & Credentials**, switch to **Live** at the top, click **Create App** and name it "华府春晚售票". Copy the **Client ID** and the **Secret**.
3. In Apps Script, open **Project Settings** (gear icon) → **Script Properties** → **Add script property**, and add two:
   - `PAYPAL_CLIENT_ID` = the Client ID
   - `PAYPAL_SECRET` = the Secret
   The Secret stays inside Apps Script. It is never put on the web page or in GitHub.
4. Run `setup` once more. This adds the new columns and approves the PayPal connection, and it keeps your existing orders. Then go to **Deploy → Manage deployments → pencil → New version → Deploy**.

To test without real money first, create the app under **Sandbox** instead, set `PAYPAL_ENV: 'sandbox'` in `CONFIG`, and pay with a sandbox buyer account. Switch back to `'live'` and the Live keys when you're done.

The script charges the buyer from the Google side and checks that PayPal reports the payment COMPLETED for the exact order total before it marks seats sold. It never trusts the page alone. Each PayPal transaction carries the order number, so you can match it in your PayPal activity.

## Running sales from the Sheet

| Tab | What it is |
|---|---|
| `summary` | Live totals: seats paid, reserved but unpaid, PayPal in progress, money received (and how much came through PayPal), seats left |
| `orders` | One row per booking: order number, status, buyer, email, phone, planned payment method, seats, count, subtotal, group discount, total, note |
| `blocked` | Seats to take off sale, such as cast or sponsor blocks. Put one seat per row, like `H-20` or `AA-15` |

- **Mark paid:** change 状态 status to 已付款 using the dropdown.
- **Cancel:** change it to 已取消. The seats return to sale within 30 seconds on everyone's page.
- **Box-office, cast or sponsor sales:** either book them on the page yourself, or add a row to `orders` by hand. Put seat ids in the seats column separated by spaces (`J-14 J-15`) and set status to 已付款. The seats show as taken right away.
- **Seat ids** are row letter, a dash, then seat number: `A-12`, `G-101` (wheelchair), `DD-20`.
- **Look up a ticket:** the confirmation email links to `…/?order=HF27-XXXXXX&email=…`, which shows the e-tickets with QR codes. Each QR contains `HF27|order|seat`.

## How double-booking is prevented

The script takes a lock and processes one booking at a time. Just before saving, it re-reads every taken seat. If someone else booked a seat a moment earlier, the buyer gets an error, that seat is removed from their selection, and they can pick again. Prices and the group discount are calculated by the script, not by the page.

## Limits

- Free Google accounts can send about 100 emails a day through Apps Script. If one day's sales go over that, bookings still save but some emails won't go out.
- PayPal orders are checked automatically. Cash, check and other bookings are not: anyone with the link can reserve seats that way. Watch the 未收款 (not yet paid) total, and cancel bookings that are never paid by your deadline.
- The seat layout comes from my reading of the Seating Plan v1.1 image: 1,162 seats on sale. That is 640 Orchestra seats (A–R, leaving out the 37 seats of guest row E) plus 4 wheelchair spaces in row G plus 518 Upper (AA–JJ). If GMU's final map differs, edit the `ORCH` and `UP` lists in **both** `index.html` and `Code.gs`.
