# Offer mail: merchant newsletters into offer drafts

Merchant newsletters forwarded to `offerte@vinaris.app` become offer drafts that an app
admin reviews and publishes in *Impostazioni → Offerte*. Nothing is published without
that review. Curated offers and their catalog enrichment are described in
[WISHLIST_OFFERS.md](WISHLIST_OFFERS.md).

## How it works

1. `offerte@vinaris.app` is an alias of the `info@vinaris.app` mailbox (Microsoft 365).
   A mailbox rule moves mail sent to the alias into the folder **Offerte**.
2. Twice a day, the `vinaris-offer-mail.timer` runs `backend/scripts/collect_offer_mail.py`.
   The script reads **only that folder** through Microsoft Graph, with an application
   token (`services/offer_mail.py`).
3. For each message:
   - **Sender not allowed** (*Enoteche ammesse*): the message is filed away unread and
     never sent to the AI. Its sender and subject appear under *Altri messaggi* with
     *Ammetti mittente*.
   - **Allowed sender**: the AI reads the text with the admin list prompt
     (`admin.offer_list_extraction`) on the economy model, paid by the application key.
     The output is checked like a pasted list: links only if present in the text,
     prices and currencies validated, dates within 180 days. The drafts wait under
     *Posta offerte → Da rivedere*.
4. The message is moved to the subfolder **Offerte/Elaborate**. Vinaris keeps the
   sender, subject, drafts and token counts, never the message text. Closed records
   are deleted after 90 days.
5. The admin opens *Rivedi*, completes missing fields, and publishes. Publishing closes
   the message; *Scarta* closes it without publishing.

**Rereading a message.** A message is recognized by its `Message-ID`, so it is read
once. A failed AI reading is retried up to 3 times. A message ignored because its
sender was not allowed is read again if, after allowing the sender, you move it back
from *Elaborate* to *Offerte* in Outlook.

**Allowed senders.** An entry is either an address (`news@enoteca.ch`) or a domain
(`@enoteca.ch`, which also covers `mail.enoteca.ch`). Each entry sets the merchant name
and market of the drafts.

**Verified sender.** Exchange's `Authentication-Results` header (DMARC or compauth
pass) marks a message *Mittente verificato*. An unverified sender is shown in red.
This is a warning to the reviewer; it does not block the message.

## Setup (once)

### 1. Folder and rule in the mailbox

In Outlook on the web for `info@vinaris.app`, create the folder **Offerte** at the top
level or inside the Inbox. Then create a rule:

- **Condition:** *Message header includes* `offerte@vinaris.app`. The header test also
  catches mail that Gmail forwards automatically, where the `To:` line still names the
  original recipient.
- **Action:** *Move to* **Offerte**.

The same rule in Exchange Online PowerShell:

```powershell
New-InboxRule -Mailbox info@vinaris.app -Name "Vinaris offerte" `
  -HeaderContainsWords "offerte@vinaris.app" -MoveToFolder "info@vinaris.app:\Offerte"
```

### 2. Application in Microsoft Entra

1. In entra.microsoft.com, go to *App registrations → New registration*.
   - Name: `Vinaris offerte`.
   - Single tenant, no redirect URI.
2. Note the **Application (client) ID** and the **Directory (tenant) ID**.
3. Under *Certificates & secrets*, create a **client secret** and note its value. Put a
   reminder in the calendar before it expires.
4. In *Enterprise applications*, open `Vinaris offerte` and note its **Object ID**.

Do **not** add Microsoft Graph mail permissions in Entra: they would cover every
mailbox of the tenant. Grant them in Exchange, limited to one mailbox
(RBAC for Applications).

### 3. Limit the application to the info@ mailbox

```powershell
Install-Module ExchangeOnlineManagement   # once
Connect-ExchangeOnline

New-ServicePrincipal -AppId <client-id> -ObjectId <enterprise-app-object-id> -DisplayName "Vinaris offerte"
New-ManagementScope -Name "Vinaris offerte" -RecipientRestrictionFilter "PrimarySmtpAddress -eq 'info@vinaris.app'"
New-ManagementRoleAssignment -App <client-id> -Role "Application Mail.ReadWrite" -CustomResourceScope "Vinaris offerte"

# Should say InScope = True for info@ and False for any other mailbox.
Test-ServicePrincipalAuthorization -Identity <client-id> -Resource info@vinaris.app
```

The permission can take up to an hour or two to take effect.

`Mail.ReadWrite` is needed to move read messages into *Elaborate*. Exchange grants it
for the whole info@ mailbox. That Vinaris reads only the **Offerte** folder is enforced
by the code (`GraphMailbox.messages` is only called with that folder), not by
Microsoft.

### 4. Server configuration

In `backend/.env` on the server:

```dotenv
OFFER_MAIL_ENABLED=true
OFFER_MAIL_TENANT_ID=<tenant-id>
OFFER_MAIL_CLIENT_ID=<client-id>
OFFER_MAIL_CLIENT_SECRET=<secret value>
OFFER_MAIL_MAILBOX=info@vinaris.app
OFFER_MAIL_FOLDER=Offerte
OFFER_MAIL_DONE_FOLDER=Elaborate
# Optional: addresses that forward newsletters by hand (comma-separated).
OFFER_MAIL_FORWARDERS=
```

`./update.sh` applies migration `0142_offer_mail`, restarts the API and installs the
timer. Without `update.sh`:

```bash
sudo install -m 0644 deploy/systemd/vinaris-offer-mail.service /etc/systemd/system/
sudo install -m 0644 deploy/systemd/vinaris-offer-mail.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now vinaris-offer-mail.timer
```

Check by hand:

```bash
cd backend && .venv/bin/python scripts/collect_offer_mail.py
journalctl -u vinaris-offer-mail.service -n 50 --no-pager
```

In the admin panel, **Controlla ora** checks the sign-in and the folder right away
(a wrong setup is shown as an error), then reads the mail in the background.

### 5. Forward the newsletters from Gmail

1. In Gmail, go to *Settings → Forwarding and POP/IMAP → Add a forwarding address* and
   enter `offerte@vinaris.app`.
2. Gmail sends a confirmation code, which the rule files in **Offerte**. Its sender is
   not allowed, so Vinaris ignores it. Open it in Outlook and confirm.
3. Create a Gmail filter on the merchants, for example
   `from:(enoteca-a.ch OR enoteca-b.ch)`, with the action *Forward to
   offerte@vinaris.app*.

With automatic forwarding, the message keeps the merchant as sender. Allow the
merchant's domain in *Impostazioni → Offerte → Enoteche ammesse*.

A newsletter forwarded **by hand** has your Gmail address as sender. List that address
in `OFFER_MAIL_FORWARDERS` on the server (never in the repository). Vinaris then takes
the merchant from the forwarded `From:`/`Da:` line, which must still be an allowed
sender.

## Checks

```powershell
cd backend
.venv/Scripts/python.exe -m pytest tests/test_offer_mail.py
cd ../frontend
npx playwright test e2e/market-offers.spec.ts -g "newsletter"
```
