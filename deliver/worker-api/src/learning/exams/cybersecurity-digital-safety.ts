import type { ExamQuestion } from "../types.ts";

export const questions: ExamQuestion[] = [
  {
    "id": "sec-01",
    "module": "m01",
    "kind": "single",
    "prompt": "Which of these incidents is mainly an attack on availability?",
    "options": [
      "A stranger reads a private conversation in your messaging app",
      "Someone edits the bank account number on a supplier's invoice",
      "A leaked list reveals your customers' ID numbers to the public",
      "Ransomware locks a small business's order files so staff cannot open them"
    ],
    "correct": [
      3
    ],
    "explain": "Availability means you can reach your information when you need it. Locked files stop the business working even if nobody reads or changes them. The other options are confidentiality and integrity problems."
  },
  {
    "id": "sec-02",
    "module": "m01",
    "kind": "scenario",
    "prompt": "Nomsa says her accounts hold nothing worth stealing, so she uses one password for her email, her cloud storage and a gaming site. Which response is most accurate?",
    "options": [
      "Her email is the real prize, because it can reset her other accounts, so the reuse puts much more than a game at risk",
      "She is right, because criminals only bother with people who have large savings",
      "Only her bank account matters, so the other passwords can be shared freely",
      "The risk is small as long as she avoids using public Wi-Fi"
    ],
    "correct": [
      0
    ],
    "explain": "Email often receives password-reset links for other services, so whoever controls it can reach much more. Attackers want what an account can unlock, and reused passwords let one leak open many doors."
  },
  {
    "id": "sec-03",
    "module": "m01",
    "kind": "truefalse",
    "prompt": "Defence in depth means choosing one very strong protection and relying on it alone.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      1
    ],
    "explain": "Defence in depth stacks several layers, such as unique passwords, a second sign-in step, updates, awareness and backups, so that when one layer fails another still stands in the way."
  },
  {
    "id": "sec-04",
    "module": "m02",
    "kind": "single",
    "prompt": "Which choice is the strongest password for an account you will sometimes type by hand?",
    "options": [
      "Your dog's name with a capital letter, a number and an exclamation mark added",
      "Five unrelated, randomly chosen words strung together",
      "A line from your favourite song with a few letters swapped for symbols",
      "A short word you like, with the usual letter swaps such as an a for an @"
    ],
    "correct": [
      1
    ],
    "explain": "Length and unpredictability matter most. Random unrelated words give a long password that is also easy to remember, while decorated words, song lines and familiar swaps follow patterns guessing software tries early."
  },
  {
    "id": "sec-05",
    "module": "m02",
    "kind": "single",
    "prompt": "Why can a leak from a small website endanger your email account?",
    "options": [
      "Websites routinely share their password lists with email providers",
      "Passwords on every other account expire when one site is breached",
      "Long passwords cannot be stored safely by any website",
      "Criminals try leaked email and password pairs on other services, and a reused password will work there"
    ],
    "correct": [
      3
    ],
    "explain": "Leaked pairs are collected and tried on other services. If your email uses the same password as the breached site, the attacker walks in. A unique password makes the leak useless elsewhere."
  },
  {
    "id": "sec-06",
    "module": "m02",
    "kind": "multi",
    "prompt": "A service you use announces a data breach. Select all that apply: which actions are sensible?",
    "options": [
      "Change that account's password using the official app or a website address you type yourself",
      "Add a '1' to the end of the old password and carry on using it",
      "Replace the same password on any other account where you reused it",
      "Turn on a second sign-in step for that account"
    ],
    "correct": [
      0,
      2,
      3
    ],
    "explain": "Change the exposed password, remove it everywhere it was reused and add a second step. A small tweak to the old password is predictable and still leaves you exposed."
  },
  {
    "id": "sec-07",
    "module": "m03",
    "kind": "scenario",
    "prompt": "Chipo is watching television when her phone shows a sign-in approval request for her email. She has not tried to sign in anywhere. What should she do?",
    "options": [
      "Approve it, then check whether anything in the account has changed",
      "Ignore it, since the request will expire on its own",
      "Approve it so the prompts stop, then think about it tomorrow",
      "Deny it and change the account's password, because someone may already know it"
    ],
    "correct": [
      3
    ],
    "explain": "A prompt you did not trigger means someone has your password. Deny it and change the password. Approving to make the buzzing stop is exactly what attackers hope for."
  },
  {
    "id": "sec-08",
    "module": "m03",
    "kind": "single",
    "prompt": "Which statement best reflects the course's advice about SMS codes as a second factor?",
    "options": [
      "They are far better than no second factor, but stronger options are better for email and banking because a SIM swap can expose the codes",
      "They are the strongest option available and should be preferred to everything else",
      "They are worthless and are better turned off",
      "They are safe from fake websites because they arrive on your phone"
    ],
    "correct": [
      0
    ],
    "explain": "Any MFA beats none. SMS codes travel over the phone network, so a SIM swap can expose them, and they can be typed into a fake site. Choose an authenticator app, hardware key or passkey for the accounts that matter most."
  },
  {
    "id": "sec-09",
    "module": "m03",
    "kind": "truefalse",
    "prompt": "A genuine service will never need you to read out a one-time code it has just sent to your phone.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      0
    ],
    "explain": "One-time codes are for you to type into the service yourself. Anyone asking you to read one out, forward it or share it is trying to take over your account."
  },
  {
    "id": "sec-10",
    "module": "m04",
    "kind": "scenario",
    "prompt": "You are expecting a parcel when a text says it is held until you pay a small redelivery fee through a link. What is the best next step?",
    "options": [
      "Pay it, since the amount is too small for a scammer to bother with",
      "Reply to the message asking them to confirm the courier's name",
      "Ignore the link and check the courier's or the shop's own app or website for the parcel's status",
      "Forward the link to a friend to see whether they received the same text"
    ],
    "correct": [
      2
    ],
    "explain": "The small fee is the hook, and the link leads to a page that collects card details. Checking through the official app or site, which you chose yourself, is the verification habit the course teaches."
  },
  {
    "id": "sec-11",
    "module": "m04",
    "kind": "single",
    "prompt": "What does verifying through a second channel mean?",
    "options": [
      "Replying to the suspicious message to ask if it is genuine",
      "Confirming a request using contact details you already trust, not ones supplied by the sender",
      "Sending the same reply from two different email addresses",
      "Asking the sender to repeat the request by text as well as by email"
    ],
    "correct": [
      1
    ],
    "explain": "A scammer controls the channel they contact you through, so checking inside it proves nothing. Use a number, app or address you already know to be genuine."
  },
  {
    "id": "sec-12",
    "module": "m04",
    "kind": "single",
    "prompt": "A recruiter you have never heard of offers you a well-paid job. Which request is the clearest sign of a scam?",
    "options": [
      "A request to send your CV and a short summary of your experience",
      "An invitation to a short video interview later in the week",
      "A message that mentions a salary range for the role",
      "A request to pay a fee for training or a uniform before you have a contract"
    ],
    "correct": [
      3
    ],
    "explain": "Real employers do not charge you to start work. A CV, an interview and a salary range are normal parts of recruitment, while upfront fees and early requests for ID or bank details are warning signs."
  },
  {
    "id": "sec-13",
    "module": "m05",
    "kind": "single",
    "prompt": "Why is syncing a folder to cloud storage not the same as having a backup?",
    "options": [
      "A locked or accidentally deleted file can sync across too, replacing the good copy unless older versions are kept",
      "Cloud services keep files for only one day before deleting them",
      "Syncing stores only the names of your files, not their contents",
      "Files in the cloud can never be recovered once they have synced"
    ],
    "correct": [
      0
    ],
    "explain": "Sync mirrors changes, including damage. A real backup keeps separate, older copies, ideally with version history, so you can go back to a good state."
  },
  {
    "id": "sec-14",
    "module": "m05",
    "kind": "scenario",
    "prompt": "Kabelo's laptop shows a note saying his files are locked unless he pays in cryptocurrency. His latest backup is on an external drive that is currently plugged in. What should he do first?",
    "options": [
      "Pay the ransom quickly, because the plugged-in drive is probably locked too",
      "Plug the backup drive into other computers to check whether it still works",
      "Disconnect the laptop from the network and the drive from the laptop, then get help before restoring anything",
      "Restart the laptop several times in case the note disappears"
    ],
    "correct": [
      2
    ],
    "explain": "Disconnecting stops the problem spreading and protects the backup. Paying brings no guarantee, and connecting the drive to other machines could spread the infection."
  },
  {
    "id": "sec-15",
    "module": "m05",
    "kind": "multi",
    "prompt": "Select all that apply: which of these are common ways malware reaches a device?",
    "options": [
      "Installing a free cracked copy of paid software",
      "Leaving the screen brightness on its highest setting",
      "Opening an unexpected invoice attachment",
      "Switching the device off overnight",
      "Running software with known weaknesses that were never updated"
    ],
    "correct": [
      0,
      2,
      4
    ],
    "explain": "Malware usually arrives through ordinary choices: pirated software, unexpected attachments and unpatched programs. Screen brightness and powering off have nothing to do with it."
  },
  {
    "id": "sec-16",
    "module": "m06",
    "kind": "single",
    "prompt": "Reading from the domain, which address most plausibly belongs to the organisation Examplebank?",
    "options": [
      "examplebank.account-check.example/login",
      "secure.examplebank-help.example/login",
      "examp1ebank.example/login",
      "online.examplebank.example/login"
    ],
    "correct": [
      3
    ],
    "explain": "The owner is the domain just before the first single slash. In the last address that is examplebank.example, with online as a label the owner chose. The others have a different owner or a lookalike spelling."
  },
  {
    "id": "sec-17",
    "module": "m06",
    "kind": "single",
    "prompt": "What is the safest way to reach your bank's website each time you bank online?",
    "options": [
      "Click the first sponsored result in a search engine",
      "Use a bookmark you saved earlier, or the bank's official app",
      "Follow the link in a text message that mentions your account",
      "Tap the link in any email that carries the bank's logo"
    ],
    "correct": [
      1
    ],
    "explain": "A bookmark or the official app takes you to an address you already trust. Search adverts, text links and logo-bearing emails can all lead to lookalike pages."
  },
  {
    "id": "sec-18",
    "module": "m06",
    "kind": "truefalse",
    "prompt": "When a fake virus alert fills your screen, the safest move is to click its Close button, because that is what it is for.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      1
    ],
    "explain": "Buttons inside a fake alert may be part of the trick. Close the browser the normal way, or restart the device, and do not call any number shown."
  },
  {
    "id": "sec-19",
    "module": "m07",
    "kind": "single",
    "prompt": "What does 'share the minimum' mean in everyday practice?",
    "options": [
      "Share personal details only with people you have known for years",
      "Hand over everything once so you are not asked again",
      "Always send personal details in an encrypted file",
      "Give an organisation only what it genuinely needs for the purpose, and ask why before giving more"
    ],
    "correct": [
      3
    ],
    "explain": "Information you never handed over cannot leak from someone else's system. The habit is to question why each detail is needed and withhold what is not."
  },
  {
    "id": "sec-20",
    "module": "m07",
    "kind": "scenario",
    "prompt": "Mpho must email a copy of her ID to a letting agent for a rental application. Which approach reduces the risk most?",
    "options": [
      "Send it only to the named agent, mark the copy with its purpose and date, and delete stored copies once the application is done",
      "Send it from a shared office mailbox so colleagues can help if there is a problem",
      "Add copies of her payslips and bank statements now to avoid being asked later",
      "Send an unmarked zip file without a password so it opens easily"
    ],
    "correct": [
      0
    ],
    "explain": "Limiting recipients, marking the copy for a single purpose and removing it afterwards follows the share-the-minimum and retention habits. Extra documents and shared mailboxes widen the exposure."
  },
  {
    "id": "sec-21",
    "module": "m07",
    "kind": "single",
    "prompt": "What does device encryption mainly protect against?",
    "options": [
      "Phishing messages that arrive while the device is in use",
      "Malware you download and install yourself",
      "A stranger reading your files while you are using an unlocked phone",
      "Someone reading the files on a locked device that is lost or stolen"
    ],
    "correct": [
      3
    ],
    "explain": "Encryption scrambles stored data so a thief who takes the hardware cannot read it. It does not stop scams or malware, and it gives little protection while the device is unlocked."
  },
  {
    "id": "sec-22",
    "module": "m08",
    "kind": "single",
    "prompt": "A visitor's phone is already on your Wi-Fi. Which router setting stops them simply logging in to the router's settings page with the manufacturer's default login?",
    "options": [
      "A longer Wi-Fi password",
      "A new, strong router admin password",
      "Hiding the name of the network",
      "Switching the router off overnight"
    ],
    "correct": [
      1
    ],
    "explain": "The admin password protects the router's settings and is separate from the Wi-Fi password. Default admin logins are widely known, so changing it is one of the most valuable router tasks."
  },
  {
    "id": "sec-23",
    "module": "m08",
    "kind": "single",
    "prompt": "Why should you be cautious about a free VPN from an unknown company?",
    "options": [
      "Free VPNs are always too slow to use",
      "VPNs are illegal to use on public networks",
      "You are trusting its owner with a view of where your traffic goes, and someone has to be paying for the servers",
      "A VPN can only be used for workplace systems"
    ],
    "correct": [
      2
    ],
    "explain": "A VPN moves your trust from the local network to the VPN company. An unknown free provider may make money from the information it can see."
  },
  {
    "id": "sec-24",
    "module": "m08",
    "kind": "multi",
    "prompt": "Select all that apply: which settings help limit the damage if your phone is stolen?",
    "options": [
      "A strong PIN or passphrase as the screen lock",
      "Showing the full text of messages on the lock screen",
      "Find-my-device switched on in advance",
      "Allowing installs from outside the official app store",
      "Device encryption turned on"
    ],
    "correct": [
      0,
      2,
      4
    ],
    "explain": "A strong lock, a locate-lock-erase feature set up before you need it and encryption all make a stolen phone far less useful. Full previews can reveal one-time codes on the lock screen, and unknown app sources add risk."
  },
  {
    "id": "sec-25",
    "module": "m09",
    "kind": "single",
    "prompt": "Why do social engineers often begin by collecting small facts from your public social media posts?",
    "options": [
      "Each fact makes a later impersonation or story more believable",
      "Those facts let them bypass the encryption on your device",
      "Social platforms are required to hand posts to anyone who asks",
      "They need the facts to install malware directly on your phone"
    ],
    "correct": [
      0
    ],
    "explain": "Names, routines and holiday dates make a fake caller or message sound genuine. Small harmless-looking details add up, which is why limiting what you post reduces the risk."
  },
  {
    "id": "sec-26",
    "module": "m09",
    "kind": "scenario",
    "prompt": "A supplier phones Lindiwe, who runs a small shop, and says their bank details have changed and today's invoice must go to the new account. The caller sounds familiar and knows the invoice number. What should she do?",
    "options": [
      "Pay as asked, since the caller knew the invoice number",
      "Pay half to the new account and half to the old one until it is sorted",
      "Ask the caller to email the new details and use those if the address looks right",
      "Hold the payment and confirm by phoning the supplier on a number she already has on file"
    ],
    "correct": [
      3
    ],
    "explain": "Knowing a few details proves little, and a voice can be copied. Confirming a bank-detail change through a trusted second channel is the rule that stops invoice fraud."
  },
  {
    "id": "sec-27",
    "module": "m09",
    "kind": "single",
    "prompt": "Which situation best describes credential stuffing?",
    "options": [
      "A criminal watches over your shoulder as you type a password",
      "Software tries email and password pairs leaked from one site on many other services",
      "A caller talks you into reading out a one-time code",
      "A fake app records what you type on your keyboard"
    ],
    "correct": [
      1
    ],
    "explain": "Credential stuffing automatically reuses leaked login pairs elsewhere. It works only against people who reuse passwords, which is why unique passwords and a second factor defeat it."
  },
  {
    "id": "sec-28",
    "module": "m10",
    "kind": "single",
    "prompt": "In a simple personal risk assessment, how do you judge the size of a risk?",
    "options": [
      "By how much the device or account originally cost",
      "By how long it is since you last changed the password",
      "By combining how likely the problem is with how damaging it would be",
      "By the number of apps installed on the device"
    ],
    "correct": [
      2
    ],
    "explain": "Risk is likelihood combined with impact. Rating both, even roughly as low, medium and high, shows you which items to fix first."
  },
  {
    "id": "sec-29",
    "module": "m10",
    "kind": "scenario",
    "prompt": "Dumi wrote down forty security tasks after reading about threats, and a month later has finished none. What does the course suggest he do?",
    "options": [
      "Reorder them into a short 30-day plan, starting with email and other key accounts, in small weekly sets",
      "Try to do all forty in one long evening to get it over with",
      "Do only the quickest tasks first, whichever account they relate to",
      "Wait until an incident happens, then use the list"
    ],
    "correct": [
      0
    ],
    "explain": "A short, ordered plan that begins with the accounts that unlock everything else gets finished. Overloaded lists tend to be abandoned, and waiting for an incident gives up the benefit of preparing."
  },
  {
    "id": "sec-30",
    "module": "m10",
    "kind": "single",
    "prompt": "After a scam, why should you keep the messages, screenshots and transaction details?",
    "options": [
      "So you can post them online to shame the scammer",
      "So you can show the scammer you know what they did",
      "So you can pay the scammer later if they ask again",
      "They help your bank, employer or the police investigate and may support a claim"
    ],
    "correct": [
      3
    ],
    "explain": "Evidence helps the people who can act, such as banks and investigators. Deleting it removes information that could help recover money or stop the criminal."
  },
  {
    "id": "sec-31",
    "module": "m01",
    "kind": "single",
    "prompt": "A freelancer wants to decide which accounts deserve the strongest protection first. Which asset should usually be treated as a high-priority starting point?",
    "options": [
      "A public music playlist with no personal details",
      "An old forum account that uses a unique password",
      "The email account used to reset access to banking, work and cloud services",
      "A weather app with no saved location or payment details"
    ],
    "correct": [
      2
    ],
    "explain": "An email account often controls password resets and receives security alerts for other services. Protecting it reduces the chance that one compromise becomes a chain of account takeovers."
  },
  {
    "id": "sec-32",
    "module": "m01",
    "kind": "single",
    "prompt": "Which question is the most useful first step when identifying a threat to a small business?",
    "options": [
      "Which device is the newest and most expensive?",
      "What information or service would cause the greatest harm if exposed, changed or unavailable?",
      "Which security product has the most features?",
      "How many warnings can the business display to staff?"
    ],
    "correct": [
      1
    ],
    "explain": "A useful threat assessment starts with assets and consequences. Identifying what matters and how it could be harmed helps a business choose proportionate safeguards instead of buying tools without a clear purpose."
  },
  {
    "id": "sec-33",
    "module": "m01",
    "kind": "truefalse",
    "prompt": "A security control is useful only when it prevents every possible attack.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      1
    ],
    "explain": "No single control stops every threat. Good security reduces likelihood or impact through several layers, and plans for detection, recovery and reporting when prevention fails."
  },
  {
    "id": "sec-34",
    "module": "m02",
    "kind": "single",
    "prompt": "What is the main security benefit of using a reputable password manager?",
    "options": [
      "It makes every account use the same memorable password",
      "It lets you safely store one unique, strong password for each service",
      "It removes the need to update devices or use multi-factor authentication",
      "It guarantees that no online service can suffer a breach"
    ],
    "correct": [
      1
    ],
    "explain": "A password manager helps create and store unique passwords so one breached service does not expose other accounts. It is one layer, not a replacement for MFA, updates or careful recovery settings."
  },
  {
    "id": "sec-35",
    "module": "m02",
    "kind": "single",
    "prompt": "How does a passkey differ from a password typed into a website?",
    "options": [
      "They are passwords that must be emailed to the service whenever you sign in",
      "They work only when a user has an SMS plan",
      "They use a cryptographic credential tied to the service and are designed to resist ordinary phishing",
      "They make account recovery unnecessary in every situation"
    ],
    "correct": [
      2
    ],
    "explain": "A passkey uses public-key cryptography, with the private credential kept on the user's device or credential manager. It is scoped to the genuine service, making it much harder to hand over to a lookalike phishing site."
  },
  {
    "id": "sec-36",
    "module": "m02",
    "kind": "multi",
    "prompt": "Select all that apply: which steps make a password manager account safer?",
    "options": [
      "Protect its master sign-in with a long, unique credential",
      "Enable a strong second factor or passkey where supported",
      "Keep recovery information current and stored safely",
      "Reuse the master password on ordinary shopping accounts"
    ],
    "correct": [
      0,
      1,
      2
    ],
    "explain": "The password manager protects many other credentials, so its own sign-in and recovery deserve extra care. A unique master credential, strong MFA and secure recovery reduce the chance of losing the whole vault."
  },
  {
    "id": "sec-37",
    "module": "m03",
    "kind": "single",
    "prompt": "You are setting up MFA and the service offers recovery codes. What should you do with them?",
    "options": [
      "Post them in a private social media group for safekeeping",
      "Store them securely somewhere separate from the device used to sign in",
      "Send them to the service's support agent if they call",
      "Use the same recovery code every time you sign in"
    ],
    "correct": [
      1
    ],
    "explain": "Recovery codes can restore access if your normal second factor is unavailable. Treat them like spare keys: store them securely, separately from the device, and replace them if exposed or used."
  },
  {
    "id": "sec-38",
    "module": "m03",
    "kind": "scenario",
    "prompt": "Aisha loses the phone that contains her authenticator app while travelling. She still has access to her email on a trusted laptop and previously saved recovery codes. What is the safest next step?",
    "options": [
      "Ask a stranger to receive the sign-in code on their phone",
      "Use the service's official recovery process and a saved recovery code, then revoke the lost device and set up a replacement factor",
      "Turn off MFA permanently on every account",
      "Search social media for someone offering account recovery"
    ],
    "correct": [
      1
    ],
    "explain": "Use the service's official recovery route and the recovery material prepared in advance. Once access is restored, remove the lost device or factor, review account activity and enrol a new secure factor."
  },
  {
    "id": "sec-39",
    "module": "m03",
    "kind": "truefalse",
    "prompt": "If an authenticator app is protected by a phone screen lock, recovery planning is still unnecessary.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      1
    ],
    "explain": "A screen lock protects the device, but a lost, damaged or replaced phone can still interrupt access. Recovery codes or another enrolled factor prevent a security measure from becoming a lockout."
  },
  {
    "id": "sec-40",
    "module": "m04",
    "kind": "single",
    "prompt": "A QR code on a parking notice opens a payment page. What should you check before entering card details?",
    "options": [
      "Whether the page uses the same colours as the parking operator",
      "Whether the QR code was printed on glossy paper",
      "Whether the destination domain matches the operator's official domain, verified independently",
      "Whether the page displays a countdown timer"
    ],
    "correct": [
      2
    ],
    "explain": "A QR code hides its destination until scanned, so it can direct users to a lookalike site. Check the actual domain and verify the payment request through the operator's official app or website."
  },
  {
    "id": "sec-41",
    "module": "m04",
    "kind": "scenario",
    "prompt": "A colleague receives an email that appears to come from the finance manager, asking for an urgent change to a supplier's bank details. The email address is almost—but not quite—the usual one. What should the colleague do?",
    "options": [
      "Make the change because the sender knows the supplier's name",
      "Reply asking the sender to confirm the new account",
      "Pause the payment change and verify it with the finance manager using a trusted contact method already on file",
      "Forward the message to the supplier and follow whichever reply arrives first"
    ],
    "correct": [
      2
    ],
    "explain": "A near-match address and urgency are common business-email-compromise warning signs. Bank-detail changes must be confirmed through a trusted, independently sourced channel before money is moved."
  },
  {
    "id": "sec-42",
    "module": "m04",
    "kind": "multi",
    "prompt": "Select all that apply: you entered your password on a page that now appears to be fake. Which immediate actions are sensible?",
    "options": [
      "Open the genuine service through its official app or a typed address and change the password",
      "Change the same password anywhere else it was reused",
      "Approve unexpected MFA prompts to prevent further warnings",
      "Review active sessions and sign out devices you do not recognise"
    ],
    "correct": [
      0,
      1,
      3
    ],
    "explain": "Assume the password may be exposed. Change it through the genuine service, replace it anywhere reused, review sessions and keep MFA prompts denied unless you initiated them. Contact the provider if recovery details were changed."
  },
  {
    "id": "sec-43",
    "module": "m05",
    "kind": "single",
    "prompt": "What does the 3-2-1 backup guideline recommend?",
    "options": [
      "Three passwords, two devices and one administrator",
      "Three copies of important data, on two types of storage, with one copy kept off-site or otherwise separate",
      "Three cloud accounts that all synchronise the same folder",
      "Three antivirus scans, two updates and one restart"
    ],
    "correct": [
      1
    ],
    "explain": "The 3-2-1 guideline reduces the chance that one event destroys every copy: keep three copies, use two kinds of storage and keep one copy separate from the main location. A backup should also be tested by restoring files."
  },
  {
    "id": "sec-44",
    "module": "m05",
    "kind": "scenario",
    "prompt": "A staff member reports a ransomware message on one office computer. The shared drive is still accessible from another computer. What should the business do first?",
    "options": [
      "Disconnect the affected computer from networks and alert the responsible IT or security contact, while avoiding actions that could destroy evidence",
      "Open the ransom note on every computer to see whether it is genuine",
      "Connect all backup drives so the files can be checked immediately",
      "Pay the demand from the first available account"
    ],
    "correct": [
      0
    ],
    "explain": "Isolate the suspected device promptly to limit spread, and escalate through the organisation's incident process. Preserve evidence and let the responsible responders assess backups and recovery; payment does not guarantee restoration."
  },
  {
    "id": "sec-45",
    "module": "m05",
    "kind": "truefalse",
    "prompt": "Installing software updates promptly can reduce exposure to vulnerabilities that attackers already know about.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      0
    ],
    "explain": "Updates often correct security weaknesses in operating systems, browsers and applications. Use official update mechanisms and prioritise supported software, while keeping tested backups and other protections in place."
  },
  {
    "id": "sec-46",
    "module": "m06",
    "kind": "single",
    "prompt": "What does HTTPS tell you about a website?",
    "options": [
      "The organisation is legitimate and its claims are accurate",
      "The connection is encrypted to the domain shown, but the site itself could still be fraudulent",
      "The site has been approved by your bank",
      "Any file downloaded from the site is safe"
    ],
    "correct": [
      1
    ],
    "explain": "HTTPS protects data in transit between your browser and the domain you reached. It does not prove that the domain belongs to the organisation you intended or that the site's content is trustworthy."
  },
  {
    "id": "sec-47",
    "module": "m06",
    "kind": "scenario",
    "prompt": "A pop-up says your browser is out of date and offers a download button. The browser itself has not shown an update notice. What should you do?",
    "options": [
      "Download the file because the message knows which browser you use",
      "Call the phone number displayed in the pop-up",
      "Close the page or tab without using its buttons, then check for updates through the browser's own settings or official source",
      "Disable browser security warnings so the message stops"
    ],
    "correct": [
      2
    ],
    "explain": "Web pages can imitate system warnings and push unwanted software. Do not use the pop-up's download or contact details; check updates through the browser's built-in update mechanism or official publisher."
  },
  {
    "id": "sec-48",
    "module": "m06",
    "kind": "multi",
    "prompt": "Select all that apply: which habits reduce risk when installing a new mobile app?",
    "options": [
      "Check the publisher and whether the app is the genuine one",
      "Review the permissions and question access that is unrelated to the app's purpose",
      "Install from a trusted official store where possible and keep the device updated",
      "Install an APK sent by an unknown person because the file name looks familiar"
    ],
    "correct": [
      0,
      1,
      2
    ],
    "explain": "Verify the publisher, use trusted distribution channels and consider whether requested permissions fit the app's function. A familiar name or icon can be copied, and sideloaded files from unknown sources add avoidable risk."
  },
  {
    "id": "sec-49",
    "module": "m07",
    "kind": "single",
    "prompt": "Which approach best reflects responsible data protection practice when collecting a customer's personal information?",
    "options": [
      "Collect every detail that might be useful in the future",
      "Collect information for a defined lawful purpose and limit it to what is necessary",
      "Keep information indefinitely in case the customer returns",
      "Share the information with partners unless the customer complains"
    ],
    "correct": [
      1
    ],
    "explain": "Sound data protection practice requires a defined, lawful purpose and data minimisation. A business should know why it needs information, collect only what is relevant and retain it only as permitted and necessary under applicable law."
  },
  {
    "id": "sec-50",
    "module": "m07",
    "kind": "scenario",
    "prompt": "A freelancer needs to send a client spreadsheet containing personal details to an accountant. The file is too large for the approved secure portal. What should the freelancer do?",
    "options": [
      "Upload it to a personal public file-sharing link",
      "Send it to a group chat and ask the accountant to delete it",
      "Use an organisation-approved secure alternative, restrict access to the intended recipient and confirm the recipient before sharing",
      "Remove the password from the spreadsheet so it opens more easily"
    ],
    "correct": [
      2
    ],
    "explain": "Personal information should be shared only through an approved channel with access limited to the intended recipient. Confirm the destination and use the organisation's secure alternative rather than creating a public or uncontrolled copy."
  },
  {
    "id": "sec-51",
    "module": "m07",
    "kind": "truefalse",
    "prompt": "Deleting a customer record from your own laptop automatically deletes every copy held in email, cloud backups and shared folders.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      1
    ],
    "explain": "Copies may remain in email, shared drives, synchronised devices and backups. A retention or deletion process must account for the systems where information was stored and follow the organisation's lawful retention obligations."
  },
  {
    "id": "sec-52",
    "module": "m08",
    "kind": "single",
    "prompt": "Why is a separate guest Wi-Fi network useful at home or in a small office?",
    "options": [
      "It makes the internet connection anonymous to every website",
      "It can keep visitors' devices separate from trusted devices and local resources",
      "It removes the need to secure the router administrator account",
      "It prevents every form of phishing and malware"
    ],
    "correct": [
      1
    ],
    "explain": "A guest network can limit what visitors' devices can reach on the local network. It does not replace a strong router admin password, current firmware or sensible security settings."
  },
  {
    "id": "sec-53",
    "module": "m08",
    "kind": "scenario",
    "prompt": "Your mobile phone suddenly loses cellular service, and shortly afterwards your email reports a password-reset attempt. What should you suspect and do?",
    "options": [
      "Assume the mobile tower is being upgraded and wait several days",
      "Suspect a possible SIM swap, contact the mobile provider through a trusted channel and secure critical accounts from another trusted device",
      "Post your phone number online to ask whether others have the same problem",
      "Turn off email security alerts until the signal returns"
    ],
    "correct": [
      1
    ],
    "explain": "Unexpected loss of service combined with account alerts can indicate a SIM swap or number takeover. Contact the provider using a trusted route and protect email and financial accounts, especially those that rely on SMS recovery."
  },
  {
    "id": "sec-54",
    "module": "m08",
    "kind": "multi",
    "prompt": "Select all that apply: which router maintenance practices improve home network security?",
    "options": [
      "Change the default administrator password",
      "Install firmware updates from the router maker or trusted service provider",
      "Use modern Wi-Fi security supported by the router and devices",
      "Publish the router's administrator password beside the network name"
    ],
    "correct": [
      0,
      1,
      2
    ],
    "explain": "A strong unique admin password, supported firmware updates and modern Wi-Fi security reduce common router risks. Keep administrator credentials private and replace unsupported equipment when practical."
  },
  {
    "id": "sec-55",
    "module": "m09",
    "kind": "single",
    "prompt": "A video call appears to show a family member asking for emergency money, but the request is unusual. What is the strongest verification step?",
    "options": [
      "Send a small amount first to test whether the request is genuine",
      "Ask a question whose answer is visible on the person's social profile",
      "End the call and contact the person through a known number or another trusted channel",
      "Trust the video because a live image cannot be manipulated"
    ],
    "correct": [
      2
    ],
    "explain": "AI-generated voice and video can imitate familiar people. Verify unusual requests through a separate trusted channel, such as a number already saved, and never let urgency replace independent confirmation."
  },
  {
    "id": "sec-56",
    "module": "m09",
    "kind": "scenario",
    "prompt": "A QR code on a poster promises a prize and asks you to install an app from a website. The promotion is not listed on the brand's official page. What is the safest response?",
    "options": [
      "Install the app but deny its camera permission",
      "Check the promotion through the brand's official site or verified account and do not install software from the poster's link",
      "Share the QR code with friends to see whether it works for them",
      "Enter your email and password to reveal the prize details"
    ],
    "correct": [
      1
    ],
    "explain": "A QR code can lead to a fake promotion or malicious download. Verify the offer independently and use the official app store or publisher rather than installing an app from an unverified page."
  },
  {
    "id": "sec-57",
    "module": "m09",
    "kind": "truefalse",
    "prompt": "A caller knowing your name, workplace and recent purchase is sufficient proof that the caller represents the organisation they claim to represent.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      1
    ],
    "explain": "Personal details can be gathered from public posts, previous breaches or data brokers. Treat them as information a caller may know, not proof of identity; verify through contact details you already trust."
  },
  {
    "id": "sec-58",
    "module": "m10",
    "kind": "single",
    "prompt": "A simple risk register is most useful when it records which combination of information?",
    "options": [
      "The device brand, purchase date and colour",
      "The threat, the asset affected, likelihood, impact, current controls and next action",
      "Only the names of staff who use each account",
      "The number of security products installed"
    ],
    "correct": [
      1
    ],
    "explain": "A practical risk register connects a threat to the asset and business consequence, then records likelihood, impact, existing safeguards and an owner or next action. This makes priorities reviewable rather than relying on memory."
  },
  {
    "id": "sec-59",
    "module": "m10",
    "kind": "scenario",
    "prompt": "You discover that a shared business mailbox may have been accessed by someone outside the organisation. What should happen after access is contained?",
    "options": [
      "Delete the mailbox so nobody can read the messages",
      "Assume the issue is resolved once the password is changed",
      "Follow the incident process: preserve relevant evidence, review forwarding rules and sessions, assess exposed information and notify the appropriate people",
      "Send a warning to every contact using the possibly compromised mailbox"
    ],
    "correct": [
      2
    ],
    "explain": "Changing a password alone may not remove attacker-created sessions or forwarding rules. A structured response checks persistence, preserves evidence, assesses what information was accessed and follows applicable reporting and notification duties."
  },
  {
    "id": "sec-60",
    "module": "m10",
    "kind": "multi",
    "prompt": "Select all that apply: which items belong in a realistic 30-day personal security action plan?",
    "options": [
      "A named action and target date for each priority",
      "A clear owner, even when the owner is you",
      "A way to confirm the change worked, such as a test restore or MFA sign-in check",
      "A promise to fix every possible risk immediately, without ranking them"
    ],
    "correct": [
      0,
      1,
      2
    ],
    "explain": "A useful plan turns priorities into owned, dated actions and includes evidence that each safeguard works. Ranking a manageable set of high-impact tasks is more likely to produce lasting improvement than an unachievable list."
  }
];
