import type { ExamQuestion } from "../types.ts";

export const questions: ExamQuestion[] = [
  {
    "id": "wp-01",
    "module": "m01",
    "kind": "single",
    "prompt": "Which of these tasks is best suited to a protected focus block in your weekly schedule?",
    "options": [
      "Approving a stack of routine leave forms",
      "Filing scanned documents into the correct folders",
      "Drafting a policy summary that needs sustained concentration",
      "Answering short scheduling questions from colleagues"
    ],
    "correct": [
      2
    ],
    "explain": "Focused work needs long, uninterrupted time in your best hours. Routine approvals, filing and quick replies are shallow work that fits into short admin slots between other activities."
  },
  {
    "id": "wp-02",
    "module": "m01",
    "kind": "single",
    "prompt": "Why does the lesson recommend leaving roughly a quarter of the working week unscheduled?",
    "options": [
      "Surprises and overruns are normal, and a fully packed plan collapses at the first one",
      "It gives managers time to review each person's calendar",
      "Unscheduled hours count as official rest breaks",
      "It reduces the number of tasks that need a priority score"
    ],
    "correct": [
      0
    ],
    "explain": "Buffer absorbs urgent requests, tasks that take longer than planned and disruptions such as power cuts. Without it, one surprise pushes everything else out of place."
  },
  {
    "id": "wp-03",
    "module": "m01",
    "kind": "scenario",
    "prompt": "A records clerk's time audit shows only about 50 minutes of unbroken work per day. Most of it is broken by walk-in enquiries, which begin when the counter opens at 09:30. Her monthly report needs two uninterrupted hours. What is the most sensible change?",
    "options": [
      "Work through lunch each day until the report is finished",
      "Ask the counter staff to stop answering enquiries altogether",
      "Work on the report in five-minute gaps between visitors",
      "Block the report in the early slot before the counter opens and treat it as a fixed calendar item"
    ],
    "correct": [
      3
    ],
    "explain": "The audit located the real problem, which is fragmented time. Moving focused work to a window that interruptions do not reach fixes it without asking anyone to stop serving the public."
  },
  {
    "id": "wp-04",
    "module": "m01",
    "kind": "single",
    "prompt": "A task scores the same priority as another, but it will take fifteen minutes while the other takes three hours. According to the lesson, how should you use effort?",
    "options": [
      "Ignore it, because effort should never affect order",
      "Use it as the tie-breaker, so the quicker of two similar tasks goes first",
      "Always do the longer task first so it is out of the way",
      "Raise the quick task's impact score to match its speed"
    ],
    "correct": [
      1
    ],
    "explain": "Deadline, impact and people waiting set the main order. When two tasks are otherwise equal, lower effort gives a quick win and frees you to start the larger job without a pending item."
  },
  {
    "id": "wp-05",
    "module": "m01",
    "kind": "single",
    "prompt": "In the urgent and important grid, what should you do with a task that is important but not yet urgent?",
    "options": [
      "Hand it to a colleague immediately",
      "Leave it until a deadline appears",
      "Remove it from the list as it is not urgent",
      "Book a block for it this week, before it turns into an emergency"
    ],
    "correct": [
      3
    ],
    "explain": "The Plan lane holds work such as updating a filing system or training a colleague. It is easy to postpone, and scheduling it early is what prevents future emergencies."
  },
  {
    "id": "wp-06",
    "module": "m01",
    "kind": "scenario",
    "prompt": "A manager says a new request is urgent. Your week is already full, and your written priority rules say that new requests are scored and that you name what moves back before accepting more. What do you do?",
    "options": [
      "Start the request immediately and let other work slip quietly",
      "Score the request, then tell the manager which planned task would move if you take it on",
      "Refuse because your schedule is full",
      "Accept it and promise to work extra hours without changing the plan"
    ],
    "correct": [
      1
    ],
    "explain": "Written rules make trade-offs visible. Naming what moves back lets the manager decide with full information, rather than discovering later that something else was missed."
  },
  {
    "id": "wp-07",
    "module": "m01",
    "kind": "multi",
    "prompt": "Which items belong in a time audit entry? Select all that apply.",
    "options": [
      "The time the activity started",
      "A written judgement of whether each interruption was rude",
      "Who or what triggered the switch to this activity",
      "A forecast of next month's workload"
    ],
    "correct": [
      0,
      2
    ],
    "explain": "An audit records when you started, what you did, its category and what started it. Judging colleagues or forecasting the future adds nothing to the evidence of where time goes."
  },
  {
    "id": "wp-08",
    "module": "m01",
    "kind": "truefalse",
    "prompt": "True or false: the rule 'new requests are added to the board and scored, not started at once' helps prevent the loudest request from automatically winning.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      0
    ],
    "explain": "Scoring gives every request a short, consistent evaluation, so urgency of tone is not mistaken for importance."
  },
  {
    "id": "wp-09",
    "module": "m02",
    "kind": "single",
    "prompt": "What does the phrase 'definition of done' mean on a task card?",
    "options": [
      "A statement of what the finished result looks like, so that everyone knows when the task is complete",
      "The date by which the task must be started",
      "A list of the colleagues who may comment on the card",
      "The name of the board column the card belongs in"
    ],
    "correct": [
      0
    ],
    "explain": "Without a definition of done, a task can drag on or be closed too early. It turns a vague topic into something that can be checked."
  },
  {
    "id": "wp-10",
    "module": "m02",
    "kind": "single",
    "prompt": "Why does the lesson say every task should have exactly one owner?",
    "options": [
      "Software tools cannot store more than one name on a card",
      "A single owner will always finish the task faster",
      "When two people share a task, each may assume the other is handling it",
      "Managers prefer short names on cards"
    ],
    "correct": [
      2
    ],
    "explain": "Others may help, but one named person is accountable for moving the task forward. Shared ownership leaves gaps where nobody acts."
  },
  {
    "id": "wp-11",
    "module": "m02",
    "kind": "single",
    "prompt": "What is the main purpose of a limit on work in progress?",
    "options": [
      "To keep the board looking short and tidy",
      "To make people finish or unblock something before starting new work",
      "To prevent anyone from working on more than one project in a year",
      "To record how many hours each person has worked"
    ],
    "correct": [
      1
    ],
    "explain": "A board with too many cards in Doing means nothing is being completed. A limit forces finishing, which is what clients and managers actually see."
  },
  {
    "id": "wp-12",
    "module": "m02",
    "kind": "single",
    "prompt": "When should you add a new column to a task board?",
    "options": [
      "Whenever someone suggests a new colour scheme",
      "Each time a new team member joins",
      "At the start of every month, to keep things fresh",
      "When work genuinely waits in that stage, such as waiting for a client"
    ],
    "correct": [
      3
    ],
    "explain": "Each additional column must be maintained. A stage earns a place only when real work waits there and the team needs to see it."
  },
  {
    "id": "wp-13",
    "module": "m02",
    "kind": "scenario",
    "prompt": "A small agency's board shows six cards that have been in the Waiting for client column for more than a week. What is the best response?",
    "options": [
      "Delete the Waiting column so the board looks cleaner",
      "Move the cards to Done to keep numbers up",
      "Send clients a regular message listing their pending items and the dates needed",
      "Wait quietly until each client replies"
    ],
    "correct": [
      2
    ],
    "explain": "The column exposed a delay that was previously hidden. A routine chase with dates for each client turns that visibility into action."
  },
  {
    "id": "wp-14",
    "module": "m02",
    "kind": "scenario",
    "prompt": "Alex goes on leave and posts in the team chat, 'Please take over the client project.' The card has an empty description and no files linked. What should have happened before the handover?",
    "options": [
      "Update the card with the steps left, link the files, state who to ask and change the owner on the card",
      "Nothing more, because a chat message is enough of a handover",
      "Email Alex's personal files to the colleague",
      "Close the card and ask the client to restart the request"
    ],
    "correct": [
      0
    ],
    "explain": "A handover works when the receiver has everything on the card itself. A chat message alone is easily forgotten and leaves the receiver guessing."
  },
  {
    "id": "wp-15",
    "module": "m02",
    "kind": "multi",
    "prompt": "Which of these belong on a useful task card? Select all that apply.",
    "options": [
      "A statement of what done looks like",
      "A copy of every file attached to each separate email",
      "One named owner",
      "The place where the working files are stored",
      "The owner's private to-do list"
    ],
    "correct": [
      0,
      2,
      3
    ],
    "explain": "A card needs a goal, an owner, a due date, steps, file locations and a done condition. Scattered attachments and private lists defeat the idea of one shared record."
  },
  {
    "id": "wp-16",
    "module": "m02",
    "kind": "truefalse",
    "prompt": "True or false: a limit on work in progress encourages people to finish work before starting new tasks.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      0
    ],
    "explain": "When the limit is reached, the team finishes or unblocks something before pulling in another card, which improves flow."
  },
  {
    "id": "wp-17",
    "module": "m03",
    "kind": "single",
    "prompt": "Five colleagues must co-edit a working report and all need access when any one of them is away. Where should the file live?",
    "options": [
      "In the author's personal cloud storage",
      "As an email attachment passed between them",
      "In the team's shared library or site",
      "On the author's laptop desktop"
    ],
    "correct": [
      2
    ],
    "explain": "A shared library belongs to the team, so the file and its permissions survive absences and staff changes. Personal storage depends on one individual."
  },
  {
    "id": "wp-18",
    "module": "m03",
    "kind": "single",
    "prompt": "What is the main advantage of sending a link to a shared file instead of emailing an attachment?",
    "options": [
      "Everyone works on the same single file, with version history showing who changed what",
      "The recipient can no longer read the file offline",
      "Links remove the need to protect confidential information",
      "Attachments cannot be opened by cloud tools"
    ],
    "correct": [
      0
    ],
    "explain": "Attachments create separate copies that drift apart. A shared file keeps one master and records changes in its history."
  },
  {
    "id": "wp-19",
    "module": "m03",
    "kind": "single",
    "prompt": "Why does the lesson's naming pattern put the date first in the form year, month, day?",
    "options": [
      "It hides the file from other users",
      "Software requires dates at the start of every name",
      "It makes the file smaller",
      "Files then list in date order when sorted by name"
    ],
    "correct": [
      3
    ],
    "explain": "Starting with year, month and day lets a name sort chronologically. A consistent pattern also helps colleagues find versions quickly."
  },
  {
    "id": "wp-20",
    "module": "m03",
    "kind": "single",
    "prompt": "When setting up sharing for a document, which approach does the lesson recommend?",
    "options": [
      "Always use anyone-with-the-link so nobody is blocked",
      "Choose the narrowest option that still allows the people who need it to do their work",
      "Share by email attachment so access can't be tracked",
      "Give edit rights to everyone as a default"
    ],
    "correct": [
      1
    ],
    "explain": "Narrow sharing limits accidental changes and exposure of sensitive information. Widen access only if the work truly requires it."
  },
  {
    "id": "wp-21",
    "module": "m03",
    "kind": "single",
    "prompt": "A manager needs to read a finished policy document but has no reason to change it. Which access level fits?",
    "options": [
      "Edit access, in case they spot a typing error",
      "Owner access, so they can delete it later",
      "No access, and a printed copy instead",
      "View-only access"
    ],
    "correct": [
      3
    ],
    "explain": "People who only need to read should not be able to alter the document. They can use comments, or ask the owner, if changes are needed."
  },
  {
    "id": "wp-22",
    "module": "m03",
    "kind": "single",
    "prompt": "In team chat tools, which kind of discussion belongs in a project channel rather than a private chat?",
    "options": [
      "A quick personal question for one colleague",
      "A discussion others may need to find again later",
      "A confidential conversation about a colleague's salary",
      "A one-line thank-you to a single colleague"
    ],
    "correct": [
      1
    ],
    "explain": "Channels keep conversations visible and searchable, so new members can read the history. Private chats suit quick questions that need no record."
  },
  {
    "id": "wp-23",
    "module": "m03",
    "kind": "scenario",
    "prompt": "Every Friday you email a stock sheet to four colleagues. Each edits their own copy, and combining the four takes hours. What is the most effective change?",
    "options": [
      "Keep one master sheet in a shared library with a named owner and edit access for the four people",
      "Ask colleagues to send changes as screenshots",
      "Email the sheet on Mondays instead of Fridays",
      "Make each colleague a separate sheet and merge them yearly"
    ],
    "correct": [
      0
    ],
    "explain": "A single shared file removes the reconciliation altogether, and version history shows who changed what if a question comes up."
  },
  {
    "id": "wp-24",
    "module": "m03",
    "kind": "multi",
    "prompt": "Which habits help keep collaboration tools quiet and useful? Select all that apply.",
    "options": [
      "Mentioning a person only when you need them to act",
      "Mentioning the whole channel for every routine update",
      "Recording team leave on a shared calendar",
      "Holding departmental decisions only in private chats",
      "Summarising an important decision in the relevant channel"
    ],
    "correct": [
      0,
      2,
      4
    ],
    "explain": "Sparing mentions, a shared leave calendar and visible decision summaries cut questions and noise. Routine channel-wide mentions teach people to ignore alerts, and private chats hide decisions."
  },
  {
    "id": "wp-25",
    "module": "m04",
    "kind": "single",
    "prompt": "What is the biggest benefit of starting routine letters from a template?",
    "options": [
      "It lets you skip proofreading",
      "Templates make documents longer",
      "Documents are consistent and fixed details are not copied wrongly from an old file",
      "Only managers can create letters this way"
    ],
    "correct": [
      2
    ],
    "explain": "A template holds layout and standard text, so each new document starts correct. You still need to check the parts that change."
  },
  {
    "id": "wp-26",
    "module": "m04",
    "kind": "single",
    "prompt": "What is the purpose of tracked changes during a document review?",
    "options": [
      "To make the document load faster",
      "To show what was proposed, by whom, so the author can accept or reject each change",
      "To protect the document with a password",
      "To remove the need for any approval"
    ],
    "correct": [
      1
    ],
    "explain": "Tracked changes leave a trail. Silent rewriting can alter meaning without anyone noticing."
  },
  {
    "id": "wp-27",
    "module": "m04",
    "kind": "single",
    "prompt": "Why use data validation with a drop-down list for a Status column?",
    "options": [
      "It makes the spreadsheet open faster",
      "It automatically completes the tasks",
      "It prevents formulas from being used",
      "It stops variants such as Done, done and Complete from mixing in the column"
    ],
    "correct": [
      3
    ],
    "explain": "Consistent values are what let you filter, count and summarise correctly. Free typing produces entries that look the same to a person but not to a formula."
  },
  {
    "id": "wp-28",
    "module": "m04",
    "kind": "single",
    "prompt": "Which formula idea counts how many rows in a Status column hold the value Waiting?",
    "options": [
      "SUM, applied to the Status column",
      "A lookup function applied to the Status header",
      "COUNTIF, or the equivalent in your spreadsheet program",
      "IF applied to the title row"
    ],
    "correct": [
      2
    ],
    "explain": "COUNTIF counts the items that meet a rule. SUM adds numbers, and lookups retrieve a matching value rather than counting."
  },
  {
    "id": "wp-29",
    "module": "m04",
    "kind": "scenario",
    "prompt": "A leave tracker's total looks too low. You discover that three rows added at the bottom fall outside the range of the total formula. What is the best fix, and what should you add afterwards?",
    "options": [
      "Extend the range to cover all rows, and add a check cell that compares the total with an independent figure",
      "Delete the three rows to match the old total",
      "Type the correct total by hand over the formula",
      "Hide the rows so the sheet looks correct"
    ],
    "correct": [
      0
    ],
    "explain": "The root cause is a formula range that does not cover new data. Fixing it and adding a check means any future mismatch shows up immediately."
  },
  {
    "id": "wp-30",
    "module": "m04",
    "kind": "scenario",
    "prompt": "You must send a quotation to a new client. The editable draft still contains tracked changes and internal comments about the margin. What should you do first?",
    "options": [
      "Send the draft as it is, since the client will ignore comments",
      "Rename the file to Final and send it unchanged",
      "Accept or reject the changes, remove internal comments and send a PDF",
      "Print it and scan it without checking the contents"
    ],
    "correct": [
      2
    ],
    "explain": "Hidden comments and tracked changes can reveal internal discussions. Cleaning the file and sending a PDF protects your organisation."
  },
  {
    "id": "wp-31",
    "module": "m04",
    "kind": "multi",
    "prompt": "Which features describe a clean task register that can be filtered and sorted? Select all that apply.",
    "options": [
      "A single header row",
      "One record on each row",
      "Merged title cells in the middle of the data",
      "Subtotals mixed between the records",
      "A drop-down list for the status field"
    ],
    "correct": [
      0,
      1,
      4
    ],
    "explain": "Clean data follows consistent rows and columns with controlled values. Merged cells and subtotals inside the data break filters and formulas."
  },
  {
    "id": "wp-32",
    "module": "m04",
    "kind": "truefalse",
    "prompt": "True or false: text enlarged and bolded by hand will appear in an automatically generated contents list.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      1
    ],
    "explain": "Contents lists are built from the heading styles. Manual formatting looks like a heading, but the software does not recognise it as one."
  },
  {
    "id": "wp-33",
    "module": "m05",
    "kind": "single",
    "prompt": "According to the lesson, which three things should the first lines of a work message make clear?",
    "options": [
      "What you need, from whom, and by when",
      "Your title, your department and your phone number",
      "A greeting, a joke and the weather",
      "The history of the project, then the deadline last"
    ],
    "correct": [
      0
    ],
    "explain": "Readers often see only the subject and first sentence on a phone. Putting the request, the person and the date at the top makes the message actionable."
  },
  {
    "id": "wp-34",
    "module": "m05",
    "kind": "single",
    "prompt": "An issue is urgent and tangled, with several people holding different information. Which channel does the lesson suggest?",
    "options": [
      "An email with a long attachment",
      "A post in a general announcement channel",
      "A comment on a document that nobody has opened",
      "A phone or video call, followed by a written note of what was agreed"
    ],
    "correct": [
      3
    ],
    "explain": "Calls resolve complex or urgent matters faster than written exchanges. A short follow-up note keeps a record of decisions and actions."
  },
  {
    "id": "wp-35",
    "module": "m05",
    "kind": "single",
    "prompt": "Why send a two-line written note after an important phone call?",
    "options": [
      "It proves that the call was long",
      "It records what was agreed, who will act and by when",
      "It replaces the need to take any action",
      "It lets you skip future meetings"
    ],
    "correct": [
      1
    ],
    "explain": "Without a note, people remember a call differently. A short summary prevents disputes about what was agreed."
  },
  {
    "id": "wp-36",
    "module": "m05",
    "kind": "single",
    "prompt": "When does asynchronous communication, such as a written update read later, work particularly well?",
    "options": [
      "When a decision is needed within minutes",
      "When a sensitive conversation needs tone of voice",
      "When nobody has access to written tools",
      "When people work different hours or the matter needs thought before answering"
    ],
    "correct": [
      3
    ],
    "explain": "Written updates let people respond when it suits them and with more thought. Live conversation suits urgent, complex or delicate issues."
  },
  {
    "id": "wp-37",
    "module": "m05",
    "kind": "scenario",
    "prompt": "A clinic's team chat has 40 messages a day. A patient's booking change was lost between messages about lunch. Which team agreement best prevents a repeat?",
    "options": [
      "Ask staff to type in capital letters for important messages",
      "Separate urgent booking messages from general chat, and enter every change in the booking sheet",
      "Ban all chat groups and rely on memory",
      "Add everyone's families to the group for oversight"
    ],
    "correct": [
      1
    ],
    "explain": "Chat is a poor record for decisions. A dedicated channel for urgent items and a rule to enter changes in the proper system keeps them from getting lost."
  },
  {
    "id": "wp-38",
    "module": "m05",
    "kind": "scenario",
    "prompt": "You are invited to a weekly meeting where you contribute nothing and only need to hear the outcomes. What is the best step?",
    "options": [
      "Ask the organiser whether you can receive the notes instead of attending",
      "Attend but work on other tasks with the camera off",
      "Decline silently and never mention it",
      "Ask for the meeting to be held daily"
    ],
    "correct": [
      0
    ],
    "explain": "Meetings cost everyone's time. Asking openly lets the organiser decide, and the notes still reach you."
  },
  {
    "id": "wp-39",
    "module": "m05",
    "kind": "multi",
    "prompt": "Which items belong in good meeting notes? Select all that apply.",
    "options": [
      "Decisions that were made",
      "A word-for-word transcript of every remark",
      "Actions with an owner and a deadline",
      "Questions that remain open",
      "Private opinions about each attendee"
    ],
    "correct": [
      0,
      2,
      3
    ],
    "explain": "Notes exist to carry decisions, actions and open questions forward. Transcripts and personal opinions add length without helping anyone act."
  },
  {
    "id": "wp-40",
    "module": "m05",
    "kind": "truefalse",
    "prompt": "True or false: a default such as 'if I hear nothing by Thursday noon I will go ahead' suits any decision, including those that carry serious risk.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      1
    ],
    "explain": "Defaults save time on routine matters. Risky decisions need an explicit reply from the person responsible."
  },
  {
    "id": "wp-41",
    "module": "m06",
    "kind": "single",
    "prompt": "Which of these tasks is the safest and most suitable use of an approved AI assistant?",
    "options": [
      "Producing exact payroll figures for the month-end run",
      "Deciding which employee should be disciplined",
      "Rewording your own rough email to sound more polite, then checking that the meaning has not changed",
      "Writing legal advice for a client without a lawyer reading it"
    ],
    "correct": [
      2
    ],
    "explain": "You supplied the facts and can check the result. Payroll, discipline and legal advice need exact, accountable work by the people responsible."
  },
  {
    "id": "wp-42",
    "module": "m06",
    "kind": "single",
    "prompt": "You want help drafting a reply, but you are unsure whether any AI tool is approved for your employer's data. What is the safest approach?",
    "options": [
      "Paste everything, since the tool is only a draft helper",
      "Describe the situation with placeholders instead of real names and numbers, and ask which tools are approved",
      "Use a free tool on your personal phone with real data",
      "Skip checking policy because the draft will be edited"
    ],
    "correct": [
      1
    ],
    "explain": "Placeholders give the assistant what it needs without exposing real details. Ask your manager or IT contact before using any tool with real information."
  },
  {
    "id": "wp-43",
    "module": "m06",
    "kind": "single",
    "prompt": "A report you sent included an invented figure from an AI draft. Who is accountable for the error?",
    "options": [
      "The AI tool, because it produced the figure",
      "The tool's provider",
      "Nobody, because the figure came from software",
      "You, the person who sent the work"
    ],
    "correct": [
      3
    ],
    "explain": "Responsibility stays with the person who uses and sends the output. Checking facts and figures before sending is part of your job."
  },
  {
    "id": "wp-44",
    "module": "m06",
    "kind": "single",
    "prompt": "Which prompt instruction directly reduces the risk of invented details in a draft?",
    "options": [
      "Ask it to make the answer as impressive as possible",
      "Tell it to fill gaps with its best guess",
      "Supply the facts yourself and tell the assistant not to add dates, prices or policies you did not give",
      "Keep the prompt as short as possible"
    ],
    "correct": [
      2
    ],
    "explain": "Giving the facts means the tool mostly formats your content. An explicit limit tells it not to fill gaps with its own material."
  },
  {
    "id": "wp-45",
    "module": "m06",
    "kind": "single",
    "prompt": "Why should references and quotations from an AI assistant be confirmed in the original source?",
    "options": [
      "They can look genuine even when the source or quotation does not exist",
      "Assistants refuse to give any references",
      "Original sources are always wrong",
      "References never matter in workplace documents"
    ],
    "correct": [
      0
    ],
    "explain": "Assistants produce fluent text from patterns and can fabricate sources. Check anything you intend to rely on."
  },
  {
    "id": "wp-46",
    "module": "m06",
    "kind": "single",
    "prompt": "What does an AI use register help you do?",
    "options": [
      "Prove that the tool is always right",
      "Share your prompts with competitors",
      "Record which tasks use assistance, which data is allowed, what checks apply and which uses to stop",
      "Avoid the need for any verification"
    ],
    "correct": [
      2
    ],
    "explain": "The register turns experimentation into a method with clear limits. It also gives you a record if questions arise later."
  },
  {
    "id": "wp-47",
    "module": "m06",
    "kind": "scenario",
    "prompt": "A manager suggests using an AI assistant to decide which of two employees to dismiss. How should you respond?",
    "options": [
      "Decline to use it for that decision, because judgements about people must stay with accountable humans",
      "Paste both personnel files into the tool to be thorough",
      "Use it and quote its answer as the final reason",
      "Ask it to choose randomly and note that in the file"
    ],
    "correct": [
      0
    ],
    "explain": "Decisions about people carry serious consequences and need human accountability. Feeding personnel files into a tool would also risk exposing personal data."
  },
  {
    "id": "wp-48",
    "module": "m06",
    "kind": "multi",
    "prompt": "Which items should never be entered into an AI tool your employer has not approved for them? Select all that apply.",
    "options": [
      "Staff salaries",
      "The text of a published, non-sensitive news article",
      "Learner or patient records",
      "A request for a generic meeting agenda with no names",
      "Account passwords"
    ],
    "correct": [
      0,
      2,
      4
    ],
    "explain": "Salaries, personal records and passwords are confidential or personal data. Public text and generic requests without sensitive details carry little risk."
  },
  {
    "id": "wp-49",
    "module": "m07",
    "kind": "single",
    "prompt": "A team planned 50 tasks and has finished 35. What is the completion rate?",
    "options": [
      "35 percent",
      "15 percent",
      "143 percent",
      "70 percent"
    ],
    "correct": [
      3
    ],
    "explain": "Completion rate is tasks done divided by tasks planned, times 100: 35 divided by 50 is 0.70, so 70 percent."
  },
  {
    "id": "wp-50",
    "module": "m07",
    "kind": "single",
    "prompt": "Three tasks were finished this week, taking 3, 4 and 8 days from start to done. What is the average cycle time?",
    "options": [
      "4 days",
      "5 days",
      "8 days",
      "15 days"
    ],
    "correct": [
      1
    ],
    "explain": "Total days are 3 plus 4 plus 8, which is 15. Dividing by 3 finished tasks gives 5 days."
  },
  {
    "id": "wp-51",
    "module": "m07",
    "kind": "single",
    "prompt": "A purchase approval needs 45 minutes of hands-on work but takes three working days of 7.5 hours each from start to finish. Roughly what share of the elapsed time is working time?",
    "options": [
      "About 33 percent",
      "About 0.3 percent",
      "About 10 percent",
      "About 3.3 percent"
    ],
    "correct": [
      3
    ],
    "explain": "Three days of 7.5 hours is 1 350 minutes. Forty-five divided by 1 350 is about 0.033, or 3.3 percent. The rest is waiting."
  },
  {
    "id": "wp-52",
    "module": "m07",
    "kind": "single",
    "prompt": "Why does the lesson say to fix a confused process before automating it?",
    "options": [
      "Automation tools are always unavailable at first",
      "Automating a confused process only produces the confusion faster",
      "Automated steps never need checking",
      "A process with problems cannot be drawn"
    ],
    "correct": [
      1
    ],
    "explain": "Automation repeats whatever it is given. Remove waiting, duplicate entry and unnecessary steps first, then automate what is stable."
  },
  {
    "id": "wp-53",
    "module": "m07",
    "kind": "scenario",
    "prompt": "You are writing the weekly report. Two tasks are blocked because a supplier has not sent a quote, and the project is now at risk. Where should this appear?",
    "options": [
      "At the top of the report, with the status and the help you need",
      "In the last paragraph, to avoid alarming the reader",
      "Only in the team chat",
      "Left out until the supplier replies"
    ],
    "correct": [
      0
    ],
    "explain": "The reader should immediately see the status and what is needed. Burying bad news causes later surprises and loses trust."
  },
  {
    "id": "wp-54",
    "module": "m07",
    "kind": "scenario",
    "prompt": "A team changed its approval routine, introduced templates and set up reminders all in the same fortnight. Cycle time fell, and the manager asks which change helped. What is the honest answer?",
    "options": [
      "The reminders, since they are the newest idea",
      "The templates, because documents matter most",
      "It cannot be told, because three things changed at once; change one at a time in future",
      "All three helped equally, by definition"
    ],
    "correct": [
      2
    ],
    "explain": "Several simultaneous changes hide their individual effects. Changing one thing at a time and comparing results shows what actually works."
  },
  {
    "id": "wp-55",
    "module": "m07",
    "kind": "multi",
    "prompt": "Which of these are outcome-based measures of progress? Select all that apply.",
    "options": [
      "Tasks finished",
      "Number of emails sent",
      "Deadlines met",
      "Hours logged at the desk",
      "Errors found after delivery"
    ],
    "correct": [
      0,
      2,
      4
    ],
    "explain": "Outcome measures show whether work moved forward and was done well. Emails sent and hours logged can rise without any improvement."
  },
  {
    "id": "wp-56",
    "module": "m07",
    "kind": "truefalse",
    "prompt": "True or false: average cycle time is calculated by dividing the total days from start to done by the number of tasks finished.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      0
    ],
    "explain": "Adding the days for finished tasks and dividing by how many were finished gives the average time work takes from start to done."
  },
  {
    "id": "wp-57",
    "module": "m08",
    "kind": "single",
    "prompt": "According to the lesson, where do most weaknesses in a productivity system tend to sit?",
    "options": [
      "Inside the weekly schedule only",
      "Between the components, where names, dates, owners or links do not match",
      "In the colour choices of the board",
      "In the length of the progress report"
    ],
    "correct": [
      1
    ],
    "explain": "Each component may look fine alone. Tracing a task through all of them reveals mismatches and missing links."
  },
  {
    "id": "wp-58",
    "module": "m08",
    "kind": "single",
    "prompt": "Why should the schedule, the board and the report all refer to the same task list?",
    "options": [
      "It makes the files smaller",
      "It removes the need for a board",
      "It lets reports be written without checking anything",
      "So names, dates and owners stay consistent and the report counts real work"
    ],
    "correct": [
      3
    ],
    "explain": "If each component holds its own version of the tasks, they drift apart and the report stops reflecting reality."
  },
  {
    "id": "wp-59",
    "module": "m08",
    "kind": "single",
    "prompt": "Which set of habits belongs in a weekly maintenance rhythm for the system?",
    "options": [
      "Rebuild the folder structure from scratch",
      "Change all the priority rules without review",
      "Review the board, archive finished cards and write the progress report",
      "Delete the report to save time"
    ],
    "correct": [
      2
    ],
    "explain": "A short weekly routine keeps the board current and produces the report that managers read, without a major rebuild."
  },
  {
    "id": "wp-60",
    "module": "m08",
    "kind": "single",
    "prompt": "After a month, which question best tests whether the system is working?",
    "options": [
      "Were deadlines met more often, with less time spent hunting for files and chasing people?",
      "Does the board use many labels and colours?",
      "Did you use every feature in the tools?",
      "Is the progress report longer than before?"
    ],
    "correct": [
      0
    ],
    "explain": "A system is judged by outcomes: work done on time with less wasted effort. Features, colours and length do not prove value."
  },
  {
    "id": "wp-61",
    "module": "m08",
    "kind": "scenario",
    "prompt": "A regional service-office administrator is interrupted by applicants phoning about their application status, and status is held on a paper register and private spreadsheets. Which combination best addresses the problem?",
    "options": [
      "Switch off the office phone for the week",
      "Ask applicants to email so that nobody has to reply",
      "A shared register with a status drop-down, plus a fixed daily slot for status queries",
      "Keep the paper register and add more private spreadsheets"
    ],
    "correct": [
      2
    ],
    "explain": "A single shared record lets any official answer a query, and a daily slot contains the interruptions."
  },
  {
    "id": "wp-62",
    "module": "m08",
    "kind": "scenario",
    "prompt": "A hybrid team has meetings that collapse during power cuts, and people dispute what was decided. Which agreements most directly help?",
    "options": [
      "Post decisions and actions within two hours, and use a status line when offline",
      "Hold longer meetings so everyone can reconnect",
      "Stop recording decisions to save time",
      "Require everyone to work only from the office"
    ],
    "correct": [
      0
    ],
    "explain": "Written notes shared quickly mean those who dropped off can catch up, and a status line tells colleagues who is unavailable."
  },
  {
    "id": "wp-63",
    "module": "m08",
    "kind": "multi",
    "prompt": "Which items belong on the quality checklist for the complete system? Select all that apply.",
    "options": [
      "Tracing a task through schedule, board, document and report",
      "Counting how many colours the board uses",
      "An AI use register, with nothing sensitive in unapproved tools",
      "Using every feature available in the software",
      "Narrowest sharing access, with no personal data in open links"
    ],
    "correct": [
      0,
      2,
      4
    ],
    "explain": "The checklist tests whether the parts connect, whether data is protected and whether tool use is controlled. Colours and feature counts say nothing about quality."
  },
  {
    "id": "wp-64",
    "module": "m08",
    "kind": "truefalse",
    "prompt": "True or false: a system that works well in its first week needs no further review.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      1
    ],
    "explain": "Boards go stale and folders sprawl over time, so regular daily, weekly, monthly and quarterly habits keep the system healthy."
  }
];
