# 2027《华府春晚》online seat booking: setup

The ticket page is hosted for free on GitHub Pages. Every booking is written to a Google Sheet by a small Google Apps Script, and every visitor sees the same live seat status. **No payment is taken on the website.** How a sale works:

1. The buyer picks seats, enters name and email, and chooses how they'll pay: 现金 cash, 支票 check, PayPal 转账 (transfer to **Ticket@cccaa.org**, with the order number in the note) or 其它 other. The order is saved as **已预订**, and its seats stay held until it is paid or cancelled (no automatic release: `HOLD_HOURS: 0` in Code.gs). The buyer gets a booking email with payment instructions.
2. **Not paid:** nothing happens automatically. If the buyer no longer wants the seats, staff cancel the order. (Set `HOLD_HOURS` to a number of hours to turn automatic release back on; then unpaid orders turn 已过期 after that long.)
3. **Paid:** after checking the money arrived (cash, check, or the PayPal activity of Ticket@cccaa.org), the ticket team changes 状态 to **已付款**. The seats show as sold on the website and can't be picked. Within seconds the buyer gets a **pickup notice (取票通知)** email listing their seat numbers. The 取票通知 column records when it was sent.
4. **已取消** puts the seats back on sale.

For an old order that expired before auto-release was turned off, use 恢复订座 on the staff page first. That restores it if the seats are still free, or tells you they've been taken. Then mark it 已付款. If you mark it 已付款 directly and the seats were taken in the meantime, no email goes out: the 取票通知 cell turns red with "座位冲突", and the team refunds or reseats the buyer.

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

## Upgrading an existing setup (keeps all orders)

1. In Apps Script, replace all of `Code.gs` with the new `apps-script/Code.gs` and save.
2. Run `setup` once and approve the new permissions (triggers and the Sheet menu). It adds the columns 保留至 and 取票通知 at the end, and turns on a check every 10 minutes plus an instant check when a status is edited. Existing rows are not moved or deleted. Orders already 已付款 are marked "升级前已付款，未自动发送" so they don't get a surprise email. Clear that cell if you do want to send one. Older 已预订 rows have no 保留至 time, so they keep their seats until you change them.
3. Go to **Deploy → Manage deployments → pencil → Version: New version → Deploy**. The URL stays the same.
4. Reload the Sheet. A **售票 Tickets** menu appears.

The old PayPal Script Properties (`PAYPAL_CLIENT_ID`, `PAYPAL_SECRET`) are no longer used and can be deleted.

## 票务管理网页 Staff page

**https://jmu8888.github.io/2027-gala-tickets/admin.html**, for ticket staff only.

- **Login:** staff accounts live in the `staff` tab of the private Google Sheet (账号, 密码, 姓名, 启用). The passwords are never in the web page or on GitHub, and every action is checked by the Apps Script backend. After 8 wrong passwords, that account is locked for 15 minutes. A login lasts 6 hours. Running `setup` once creates the first account, `admin`, and prints its password in the log. Change it in the `staff` tab, and add a row for each salesperson. To switch an account off, set 启用 to 否.
- **待付款订单 (awaiting payment):** each booking shows the buyer, email, phone, seats and amount. The buttons are:
  - **收款 → 出票:** choose how they paid and optionally add a note, such as a check number or PayPal transaction. The order becomes 已付款, the seats show as sold, and the pickup email with seat numbers goes out.
  - **取消订单:** the seats go straight back on sale.
- **出票信息 (tickets issued):** every paid order, with seats, amount, payment method and time, and whether the pickup email was sent. **补发邮件** sends it again.
- **已过期 / 已取消:** expired and cancelled orders. An expired order can still be taken: use 已收到款 → 出票, or restore it with 恢复订座. Both only work if the seats are still free.
- **选座售票 (sell seats):** a seat map. Staff select seats, then 售出 → 出票 (paid now or a $0 comp: a 已付款 order and the pickup email), 订座待付款 (a booking held until paid or cancelled, with the booking email), 设为预留 (reserved; the public sees them as sold) or 释放. Reserved seats live in the `blocked` tab. The public page (index.html) only shows show info, prices and ticket contacts (no seats left); bookings need a staff login. OnlineTicket.html now just redirects here.
- **留言板 (message board):** notes between ticket staff, stored in the `board` tab.

Every staff action is stamped with the person's name in the order's 备注 column.

## Running sales from the Sheet

| Tab | What it is |
|---|---|
| `summary` | Live totals: seats sold, seats reserved but unpaid, money received, money awaited, expired bookings, seats left, pickup emails that could not be sent |
| `orders` | One row per booking: order number, status, buyer, email, phone, planned payment method, seats, count, subtotal, group discount, total, note |
| `blocked` | Seats to take off sale, such as cast or sponsor blocks. Put one seat per row, like `H-20` or `AA-15`. The staff page's 选座售票 tab writes here too, with who set it and when |

- **Mark paid:** change 状态 status to 已付款 using the dropdown. The pickup email goes out automatically.
- **Cancel:** change it to 已取消. The seats return to sale within 30 seconds on everyone's page.
- **Box-office, cast or sponsor sales:** either book them on the page yourself, or add a row to `orders` by hand. Put seat ids in the seats column separated by spaces (`J-14 J-15`) and set status to 已付款. The seats show as taken right away.
- **Seat ids** are row letter, a dash, then seat number: `A-12`, `G-101` (wheelchair), `DD-20`.
- **Look up an order:** emails link to `…/?order=HF27-XXXXXX&email=…`, which shows that order's seats and status.

## How double-booking is prevented

The script takes a lock and processes one booking at a time. Just before saving, it re-reads every taken seat. If someone else booked a seat a moment earlier, the buyer gets an error, that seat is removed from their selection, and they can pick again. Prices and the group discount are calculated by the script, not by the page.

## Limits

- Free Google accounts can send about 100 emails a day through Apps Script. If one day's sales go over that, bookings still save but some emails won't go out.
- Only logged-in staff can book seats. Unpaid bookings keep their seats until staff cancel them, so check the 待付款订单 list now and then. Check every payment before marking 已付款, because that is what sends the pickup email.
- The seat layout comes from my reading of the Seating Plan v1.1 image: 1,162 seats on sale. That is 640 Orchestra seats (A–R, leaving out the 37 seats of guest row E) plus 4 wheelchair spaces in row G plus 518 Upper (AA–JJ). If GMU's final map differs, edit the `ORCH` and `UP` lists in **both** `index.html` and `Code.gs`.
