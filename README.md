# Scene Shop Sign-In

An iPad sign-in and sign-out app for the Washington College scene shop. People choose the equipment they plan to use, certify their training and safety agreement, and sign with a finger. Every visit is a row in a Google Sheet.

The iPads load the app from GitHub Pages. The app sends entries to a small Google Apps Script attached to your sheet, which writes the rows.

## Set up

### 1. Google Sheet

1. Create a blank Google Sheet in the Drive folder where the records should live. Signature images go in a new folder beside it, so check who that folder is shared with.
2. In the sheet, choose **Extensions > Apps Script**. Delete what is there, paste in all of `google-apps-script/Code.gs`, and save.
3. In the function menu at the top, pick **setup** and click **Run**. Approve the permissions. The execution log shows the **iPad passcode**. You can see it later in the sheet under **Scene Shop > Show iPad passcode** (reload the sheet once for that menu to appear).
4. Choose **Deploy > New deployment**, type **Web app**. Set **Execute as** to **Me** and **Who has access** to **Anyone**. Deploy, then copy the web app URL ending in `/exec`.

Choose plain **Anyone**, not "Anyone with a Google account": the iPads are not signed in to Google. If plain Anyone is not offered, WashColl's Google settings are blocking it. Contact OIT at support@washcoll.edu or 410-778-7777.

The web app runs as whoever deployed it. If that account is closed, sign-ins stop reaching the sheet, so a departmental account is a good choice.

### 2. GitHub Pages

1. Put these files at the top level of a GitHub repository. On a free GitHub plan the repository must be public. It holds no sign-in data and no passcode.
2. In the repository, open **Settings > Pages**. Set **Source** to **Deploy from a branch**, choose `main` and `/ (root)`, and save. GitHub shows the site address after a minute or two.

Add `?demo` to the address to try the app without a sheet.

### 3. Each iPad

1. Open the site in Safari, then **Share > Add to Home Screen**.
2. Open it **from the Home Screen icon** and enter the web app URL, the passcode and a name for that iPad. Do this in the Home Screen app, not in Safari, because the two do not share settings.
3. Sign in and out once and check the row in the sheet.
4. To keep the iPad on this app, turn on **Settings > Accessibility > Guided Access**, open the app and triple-click the top button (or the Home button).

## Day to day

- **Change the equipment list:** edit the **Equipment** tab in the sheet. iPads pick it up within a couple of minutes.
- **Change the certification wording:** edit `config.js`. Each row keeps the exact wording that person agreed to.
- **Forgotten sign-outs:** after 14 hours the visit is marked "No sign-out recorded" and leaves the iPad list. No sign-out time is made up.
- **No Wi-Fi:** entries are saved on the iPad and sent when the connection returns, with their original times. Do not delete the Home Screen app while it says entries are waiting.
- **Lost iPad:** in Apps Script, open **Project Settings > Script Properties**, change `PASSCODE`, and reconnect the remaining iPads.
- **Changing `Code.gs`:** use **Deploy > Manage deployments > Edit > New version**. That keeps the same URL.

In the log tab, columns can be moved and new ones added, but do not rename or delete the original headers.

The training checkbox records what a person certifies. The app does not check it against training records.
