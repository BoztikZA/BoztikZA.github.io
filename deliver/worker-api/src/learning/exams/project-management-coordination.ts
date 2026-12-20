import type { ExamQuestion } from "../types.ts";

export const questions: ExamQuestion[] = [
  {
    "id": "pm-01",
    "module": "m01",
    "kind": "single",
    "prompt": "Which feature most clearly separates a project from ongoing operations?",
    "options": [
      "It is a temporary effort with a defined end that produces a unique result",
      "It involves staff from more than one department",
      "It costs more than the organisation's routine work",
      "It is led by someone with the title of project manager"
    ],
    "correct": [
      0
    ],
    "explain": "A project is temporary and creates something that did not exist before. Cross-department teams, high cost and job titles can all occur in routine operations, so none of them defines a project."
  },
  {
    "id": "pm-02",
    "module": "m01",
    "kind": "single",
    "prompt": "In the project life cycle taught in this course, when does monitoring of progress, cost and risk begin?",
    "options": [
      "Only once closure starts and results can be measured",
      "After planning ends, as a separate phase before the work starts",
      "Only when the sponsor asks for a status update",
      "During execution, alongside the work from the first week"
    ],
    "correct": [
      3
    ],
    "explain": "Monitoring runs alongside execution from the beginning. Waiting until the end means problems are found when they can no longer be fixed cheaply."
  },
  {
    "id": "pm-03",
    "module": "m01",
    "kind": "single",
    "prompt": "A sponsor asks for more features, an earlier date and a smaller budget all at once. What does the relationship between scope, time, cost and quality tell the project manager?",
    "options": [
      "All three requests can be met if the team simply works harder",
      "Only cost matters, because the other three follow from it",
      "Changing one usually affects at least one other, so the trade-off must be made visible",
      "Quality can absorb any change without a visible consequence"
    ],
    "correct": [
      2
    ],
    "explain": "The four pull against each other. A good coordinator states the trade-off openly, for example that an earlier date will cost more or reduce scope, and lets the sponsor choose."
  },
  {
    "id": "pm-04",
    "module": "m01",
    "kind": "single",
    "prompt": "Which approach organises work as cards on a board, with a limit on how many can be in progress at once and no fixed-length cycles?",
    "options": [
      "Kanban",
      "Scrum",
      "Predictive (waterfall) planning",
      "A gated charter review"
    ],
    "correct": [
      0
    ],
    "explain": "Kanban uses a board and work-in-progress limits without fixed cycles. Scrum works in fixed-length sprints, and predictive planning plans most of the work up front."
  },
  {
    "id": "pm-05",
    "module": "m01",
    "kind": "scenario",
    "prompt": "A regional service organisation must replace its filing system by a fixed date within a fixed budget. The requirements are clear and rework after installation would be very costly. Which approach fits best?",
    "options": [
      "Scrum, with two-week sprints and no agreed end scope",
      "Kanban, with no plan because requirements will emerge",
      "No chosen method, to avoid the cost of planning",
      "Predictive, with a plan agreed before the work starts"
    ],
    "correct": [
      3
    ],
    "explain": "Clear requirements, a fixed date and expensive rework favour a predictive plan. Agile suits uncertain requirements where feedback on early versions shapes the work."
  },
  {
    "id": "pm-06",
    "module": "m01",
    "kind": "scenario",
    "prompt": "A community group is commissioning a booking app. Nobody has used a similar tool, and members are happy to try early versions. The treasurer has set a firm spending ceiling. What is the most sensible approach?",
    "options": [
      "Predictive: sign a complete specification before any building starts",
      "Hybrid: keep the budget and key dates fixed, and build the features in short cycles with feedback",
      "Pure Kanban: drop budget tracking since the work is flexible",
      "Operations management, because the app will be used every day"
    ],
    "correct": [
      1
    ],
    "explain": "A fixed ceiling needs predictive control, while uncertain features suit iterative feedback. A hybrid matches each part of the project to the way it is best managed."
  },
  {
    "id": "pm-07",
    "module": "m01",
    "kind": "multi",
    "prompt": "Which statements about project roles are accurate? Select all that apply.",
    "options": [
      "The sponsor owns the business case and releases funds",
      "The project manager normally signs the charter in place of the sponsor",
      "The project manager is responsible for delivery, often without line authority over team members",
      "The sponsor carries out most of the day-to-day tasks",
      "Team members always report to the project manager in their normal jobs"
    ],
    "correct": [
      0,
      2
    ],
    "explain": "The sponsor owns the case and the funds, and signs the charter. The PM plans, coordinates and reports, often without line authority. Team members usually report to their own managers, which is why agreements on their time matter."
  },
  {
    "id": "pm-08",
    "module": "m01",
    "kind": "truefalse",
    "prompt": "A project charter is signed by the sponsor and gives the project manager the authority to start the work.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      0
    ],
    "explain": "The charter formally authorises the project and records what the PM may decide. It is short, and detailed task lists belong in the plan."
  },
  {
    "id": "pm-09",
    "module": "m02",
    "kind": "single",
    "prompt": "Which objective is written in a measurable, time-bound way?",
    "options": [
      "Improve staff knowledge of the complaints procedure",
      "Make the complaints process as good as possible",
      "Train all 30 front-desk staff on the new complaints procedure before 15 March",
      "Make sure staff feel comfortable with the new procedure soon"
    ],
    "correct": [
      2
    ],
    "explain": "A count, a group and a date let two people judge the same result. The other statements have no measure or deadline, so success cannot be checked."
  },
  {
    "id": "pm-10",
    "module": "m02",
    "kind": "single",
    "prompt": "How does an outcome differ from an output?",
    "options": [
      "An outcome is made by the team; an output is judged by the sponsor",
      "An outcome is the change the outputs are meant to cause; an output is something the project produces",
      "An outcome is an accepted deliverable; an output is a draft",
      "An outcome is a cost saving; an output is any written document"
    ],
    "correct": [
      1
    ],
    "explain": "Outputs are the things produced, such as a moved archive or a trained team. The outcome is the benefit in the world, such as residents getting records faster. Sponsors care most about outcomes."
  },
  {
    "id": "pm-11",
    "module": "m02",
    "kind": "single",
    "prompt": "Why should acceptance criteria be agreed before the work starts?",
    "options": [
      "Agreeing how completion will be judged is much harder once work is done and opinions have formed",
      "The criteria are needed to calculate the critical path",
      "Suppliers cannot be paid until the schedule is baselined",
      "They replace the need for a written scope statement"
    ],
    "correct": [
      0
    ],
    "explain": "Criteria set in advance prevent disputes about whether a deliverable is finished. They belong inside the scope statement and have nothing to do with the path calculation."
  },
  {
    "id": "pm-12",
    "module": "m02",
    "kind": "single",
    "prompt": "What is an assumption, as the term is used in a scope statement?",
    "options": [
      "A fixed limit such as a budget ceiling or legal deadline",
      "An item the project deliberately will not deliver",
      "A request from a stakeholder to change a deliverable",
      "Something treated as true without proof, which needs an owner and a date for confirmation"
    ],
    "correct": [
      3
    ],
    "explain": "Assumptions are quiet risks: if one proves false it moves to the risk register. A fixed limit is a constraint, an excluded item is out of scope and a request to change is a change request."
  },
  {
    "id": "pm-13",
    "module": "m02",
    "kind": "scenario",
    "prompt": "Midway through a school hall project, the principal asks in the corridor for an extra power circuit. The PM's authority is CU 20 000, and the circuit would cost CU 35 000 and add four days. What should the PM do?",
    "options": [
      "Agree on the spot and absorb the cost within existing lines",
      "Refuse it for good, because change requests harm the schedule",
      "Record a change request with its impact and send it to the sponsor, since it exceeds her authority",
      "Approve it now and update the plan after the work is done"
    ],
    "correct": [
      2
    ],
    "explain": "Requests should be written down, assessed for impact and decided at the right level. At CU 35 000 this exceeds the PM's CU 20 000 authority, so the sponsor or steering group decides."
  },
  {
    "id": "pm-14",
    "module": "m02",
    "kind": "scenario",
    "prompt": "A community representative assumes that old files will be digitised during a records move, but the project's scope says nothing either way. What is the best way to prevent a dispute in month three?",
    "options": [
      "State digitising as an explicit exclusion and confirm it with the stakeholders in writing",
      "Wait to see whether anyone raises it again before writing anything",
      "Add digitising to the plan without changing the budget",
      "Delete the exclusions list because it invites argument"
    ],
    "correct": [
      0
    ],
    "explain": "Specific exclusions stop different assumptions from turning into disputes. Quietly adding work, or waiting, only moves the argument to a later and costlier moment."
  },
  {
    "id": "pm-15",
    "module": "m02",
    "kind": "multi",
    "prompt": "Which items should a change request record before a decision is made? Select all that apply.",
    "options": [
      "The effect on schedule and cost",
      "A guarantee that the change will be approved",
      "Who asked for the change and why",
      "The names of team members who disagree",
      "The impact on quality and risk"
    ],
    "correct": [
      0,
      2,
      4
    ],
    "explain": "A change request describes the change, its reason and its impact on scope, time, cost, quality and risk so the right person can decide. It never guarantees approval."
  },
  {
    "id": "pm-16",
    "module": "m02",
    "kind": "truefalse",
    "prompt": "Adding an unrequested extra feature without raising a change request is acceptable, provided it is done within the team's normal working hours.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      1
    ],
    "explain": "Unrequested extras are gold plating. They consume time and budget and create more to test and maintain. A worthwhile extra should be proposed as a change request."
  },
  {
    "id": "pm-17",
    "module": "m03",
    "kind": "single",
    "prompt": "What does the 100% rule require of a work breakdown structure?",
    "options": [
      "Every work package must be at least 100 hours long",
      "Each task must be fully complete before the next begins",
      "The structure must list every activity in date order",
      "The pieces at each level add up to the whole scope above them, with nothing missing and nothing extra"
    ],
    "correct": [
      3
    ],
    "explain": "The rule is about completeness: the children of each item cover that item's scope exactly. A WBS organises deliverables and work packages, and sequencing comes later."
  },
  {
    "id": "pm-18",
    "module": "m03",
    "kind": "single",
    "prompt": "A task has an optimistic estimate of 3 days, a most likely estimate of 6 days and a pessimistic estimate of 15 days. Using Expected = (O + 4M + P) / 6, what is the expected duration?",
    "options": [
      "8 days",
      "7 days",
      "6 days",
      "9 days"
    ],
    "correct": [
      1
    ],
    "explain": "Expected = (3 + 4 x 6 + 15) / 6 = (3 + 24 + 15) / 6 = 42 / 6 = 7 days. The simple average of the three numbers is 8, and the most likely value alone is 6."
  },
  {
    "id": "pm-19",
    "module": "m03",
    "kind": "single",
    "prompt": "In a schedule network, an activity has an earliest start of day 10, a latest start of day 16 and a duration of 4 days. How much float does it have?",
    "options": [
      "4 days",
      "10 days",
      "6 days",
      "16 days"
    ],
    "correct": [
      2
    ],
    "explain": "Float = latest start - earliest start = 16 - 10 = 6 days. The same result comes from latest finish minus earliest finish: 20 - 14 = 6."
  },
  {
    "id": "pm-20",
    "module": "m03",
    "kind": "single",
    "prompt": "Activities and durations in working days: P (2 days, no predecessor), Q (5 days, after P), R (3 days, after P), S (4 days, after Q), T (7 days, after R) and U (2 days, after both S and T). What is the shortest possible total duration?",
    "options": [
      "13 days",
      "15 days",
      "14 days",
      "23 days"
    ],
    "correct": [
      2
    ],
    "explain": "The paths are P-Q-S-U = 2 + 5 + 4 + 2 = 13 days and P-R-T-U = 2 + 3 + 7 + 2 = 14 days. The longest path, 14 days, is the critical path and sets the minimum duration. Adding every activity gives 23, which ignores that some run in parallel."
  },
  {
    "id": "pm-21",
    "module": "m03",
    "kind": "single",
    "prompt": "Why should the critical path be recalculated after a significant schedule change?",
    "options": [
      "The critical path is fixed by the scope and never changes in practice",
      "Shortening the longest chain can make another chain the longest, so further savings on the old chain gain nothing",
      "Recalculation is needed only when the budget baseline changes",
      "Float is lost on every activity once any activity finishes"
    ],
    "correct": [
      1
    ],
    "explain": "The critical path is the longest chain, and it can shift when one chain is shortened or another is delayed. Effort spent shortening a chain that is no longer critical does not bring the end date forward."
  },
  {
    "id": "pm-22",
    "module": "m03",
    "kind": "single",
    "prompt": "What is the purpose of saving the approved schedule as a baseline?",
    "options": [
      "It prevents the schedule from ever being updated",
      "It lets task owners adjust their own dates quietly",
      "Later progress is compared with a fixed version, and changes are made through change control",
      "It replaces the need for a progress report"
    ],
    "correct": [
      2
    ],
    "explain": "A baseline is a fixed reference. If the plan is adjusted quietly each week, the project can never show how far it drifted from what was approved."
  },
  {
    "id": "pm-23",
    "module": "m03",
    "kind": "scenario",
    "prompt": "The shelving installation, which is on the critical path, will now start 4 days late. Staff training, which has 6 days of float, runs in parallel and is unaffected. If nothing else changes, what happens to the end date?",
    "options": [
      "It does not move, because training has float",
      "It moves back by about 4 days, because the delayed activity is on the critical path",
      "It moves back by 10 days, the delay plus the float",
      "It moves back by 2 days, the float minus the delay"
    ],
    "correct": [
      1
    ],
    "explain": "A delay on the critical path moves the end date by the same amount unless recovered. The float on training belongs to training and does not absorb a delay elsewhere."
  },
  {
    "id": "pm-24",
    "module": "m03",
    "kind": "multi",
    "prompt": "A PM is deciding how to protect a schedule against uncertainty. Which ideas about buffers hold up? Select all that apply.",
    "options": [
      "Padding hidden in every task tends to be used up by the task it was added to",
      "A buffer spread silently across cost lines is easier for the sponsor to trust",
      "Known delays such as supplier lead times should be left out and covered by the buffer",
      "Task estimates stay honest and the protection sits in a separate, visible block",
      "A buffer managed by the PM shows how much protection is left"
    ],
    "correct": [
      0,
      3,
      4
    ],
    "explain": "Visible buffers keep estimates honest and let everyone see consumption. Hidden padding disappears, and known delays should be scheduled as activities rather than left to the buffer."
  },
  {
    "id": "pm-25",
    "module": "m04",
    "kind": "single",
    "prompt": "Which wording describes a milestone that two different people could verify in the same way?",
    "options": [
      "Boundary wall completed and signed off by the authorised site inspector",
      "Boundary wall construction, weeks 3 to 7",
      "Site preparation phase",
      "Contractor works on the wall"
    ],
    "correct": [
      0
    ],
    "explain": "A milestone is a verifiable event with no duration. The others describe effort, a phase or activity that continues over time."
  },
  {
    "id": "pm-26",
    "module": "m04",
    "kind": "single",
    "prompt": "What is a gate when it is attached to a milestone?",
    "options": [
      "A step that automatically releases the next supplier payment",
      "A way for the team to skip tasks that look complete",
      "A record of the hours each person has worked",
      "A point where the sponsor decides, on evidence, whether to proceed, change direction or stop"
    ],
    "correct": [
      3
    ],
    "explain": "Gates are decision points. At the shelving gate, for example, the sponsor can hold the move if the room is not safe to receive records."
  },
  {
    "id": "pm-27",
    "module": "m04",
    "kind": "single",
    "prompt": "In a RACI matrix, a row shows the Records Manager as R, the IT Officer as C and the Sponsor as I, with no A. What is the problem?",
    "options": [
      "The Sponsor should be Responsible rather than Informed",
      "A Consulted role is not allowed when someone is Responsible",
      "Nobody owns the result and signs it off, so exactly one accountable person must be named",
      "The row needs a second Responsible person"
    ],
    "correct": [
      2
    ],
    "explain": "Every task needs exactly one A. Without one, everyone assumes someone else will chase the result. Several R's and C's are normal."
  },
  {
    "id": "pm-28",
    "module": "m04",
    "kind": "single",
    "prompt": "How does a task allocation plan differ from a RACI matrix?",
    "options": [
      "The matrix shows each person's role per task; the plan adds owner, dates, effort and the milestone each work package supports",
      "The matrix shows costs; the plan shows risks",
      "The matrix is for suppliers; the plan is for the sponsor",
      "The plan replaces the matrix once work starts"
    ],
    "correct": [
      0
    ],
    "explain": "The matrix sets out roles. The allocation plan turns them into a weekly expectation for each person with dates and effort."
  },
  {
    "id": "pm-29",
    "module": "m04",
    "kind": "single",
    "prompt": "A clerk can give 12 hours a week to a project. One task needs 54 hours of her effort. If she works only on this task at her available rate, how many whole weeks does it need, rounding up?",
    "options": [
      "4 weeks",
      "6 weeks",
      "5 weeks",
      "7 weeks"
    ],
    "correct": [
      2
    ],
    "explain": "54 / 12 = 4.5 weeks, which rounds up to 5 whole weeks. If the schedule allows fewer, the PM must add help, move the date or narrow the scope."
  },
  {
    "id": "pm-30",
    "module": "m04",
    "kind": "scenario",
    "prompt": "A PM is preparing a cost baseline. The cost lines total CU 740 000, and the sponsor wants a visible contingency reserve equal to 10% of that base budget, added on top. What total budget should be put forward?",
    "options": [
      "CU 754 000",
      "CU 814 000",
      "CU 822 000",
      "CU 840 000"
    ],
    "correct": [
      1
    ],
    "explain": "Contingency = 10% of CU 740 000 = CU 74 000. Total = CU 740 000 + CU 74 000 = CU 814 000. CU 822 000 would result from treating the contingency as 10% of the total, which is not what the sponsor asked for."
  },
  {
    "id": "pm-31",
    "module": "m04",
    "kind": "multi",
    "prompt": "A team member is scheduled for more hours than she has available. Which actions are sound ways to resolve the overload? Select all that apply.",
    "options": [
      "Move tasks to other weeks within their float",
      "Reduce the estimated hours on paper so they fit her availability",
      "Add help, adjust the dates or narrow the scope",
      "Remove her name and give the work to the whole team",
      "Record the decision so the sponsor can see the trade-off"
    ],
    "correct": [
      0,
      2,
      4
    ],
    "explain": "An overload needs a real change: shift work using float, add capacity, extend the dates or reduce scope, and record the choice. Shrinking estimates on paper or assigning work to nobody in particular does not change how long it takes."
  },
  {
    "id": "pm-32",
    "module": "m04",
    "kind": "truefalse",
    "prompt": "The contingency reserve should be spread quietly across the individual cost lines so that each line owner can use it as needed.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      1
    ],
    "explain": "Hidden margins inflate the lines and make the true reserve invisible. Contingency should be one visible line, released by a stated rule and tracked."
  },
  {
    "id": "pm-33",
    "module": "m05",
    "kind": "single",
    "prompt": "Which statement follows the cause, event and effect structure for a risk?",
    "options": [
      "Power problems at the venue",
      "The registration system might be unreliable",
      "Generator risk: high priority",
      "Because the venue's backup generator is untested, a power cut may stop the registration system, leaving several hundred parents queuing"
    ],
    "correct": [
      3
    ],
    "explain": "A usable risk statement names a cause, an event that may happen and its effect. The other options are labels that cannot be scored or managed."
  },
  {
    "id": "pm-34",
    "module": "m05",
    "kind": "single",
    "prompt": "A risk has probability 3 and impact 4 on the 1 to 5 scales used in this course. The bands are low 1 to 5, medium 6 to 11 and high 12 to 25. What are its score and band?",
    "options": [
      "7, medium",
      "12, medium",
      "12, high",
      "15, high"
    ],
    "correct": [
      2
    ],
    "explain": "Score = probability x impact = 3 x 4 = 12, which falls in the high band (12 to 25). Adding the two numbers to get 7 is not how the score is calculated."
  },
  {
    "id": "pm-35",
    "module": "m05",
    "kind": "single",
    "prompt": "Which response is an example of transfer?",
    "options": [
      "Ordering shelving early to shorten the supplier lead time",
      "Requiring the removal contractor to carry transit insurance under a fixed-price contract",
      "Moving the move date to avoid the month-end billing peak",
      "Noting the risk and setting aside CU 5 000 of contingency for it"
    ],
    "correct": [
      1
    ],
    "explain": "Transfer shifts the financial consequence to a third party through contract or insurance. Ordering early is mitigation, rescheduling is avoidance and setting money aside is active acceptance."
  },
  {
    "id": "pm-36",
    "module": "m05",
    "kind": "single",
    "prompt": "What is a risk trigger?",
    "options": [
      "The score above which a risk is closed",
      "The person who answers for the risk",
      "An observable early sign that the risk is becoming real",
      "The money set aside to pay for the response"
    ],
    "correct": [
      2
    ],
    "explain": "A trigger, such as no dispatch confirmation by day 12, turns a worry into something to watch for. Without one, the first warning is the missed date."
  },
  {
    "id": "pm-37",
    "module": "m05",
    "kind": "scenario",
    "prompt": "On day 12 the supplier has not confirmed dispatch of the shelving, which is the trigger recorded for risk R1, and the risk owner has a contingency plan. What should the owner do first?",
    "options": [
      "Wait until the delivery date to see whether the trigger was a false alarm",
      "Tell the PM the same day and start the contingency plan while options are still open",
      "Lower the risk score so it no longer looks urgent",
      "Record the delay in the issues log only after the date has been missed"
    ],
    "correct": [
      1
    ],
    "explain": "Triggers exist so that action can start early, when there is still a choice of responses. Waiting or hiding the signal removes the advantage of having a trigger."
  },
  {
    "id": "pm-38",
    "module": "m05",
    "kind": "scenario",
    "prompt": "A contractor's insurance excludes damage caused by the client's failure to provide access. The loading dock gate at the new building is often locked on weekends. Which action best addresses this?",
    "options": [
      "Have security confirm gate access in writing before move days, because the insurance would not cover this loss",
      "Rely on the insurance, since a policy exists",
      "Accept the risk and say nothing to the contractor",
      "Drop the insurance requirement to cut cost"
    ],
    "correct": [
      0
    ],
    "explain": "Insurance transfers cost only for what it covers, so the exclusions must be read. A mitigation that removes the cause, locked gates, closes the gap the policy leaves."
  },
  {
    "id": "pm-39",
    "module": "m05",
    "kind": "multi",
    "prompt": "Which are sound ways of finding risks, as described in this course? Select all that apply.",
    "options": [
      "Review each assumption in the scope statement",
      "Wait for issues to occur and then log them as risks",
      "Walk through the WBS and ask what could stop each package",
      "Score each risk before any have been identified",
      "Ask people who have done similar work before"
    ],
    "correct": [
      0,
      2,
      4
    ],
    "explain": "Assumptions, the WBS and experienced people are all sources of risks. Risks are identified first and then scored, and waiting for problems turns risks into issues."
  },
  {
    "id": "pm-40",
    "module": "m05",
    "kind": "truefalse",
    "prompt": "Transferring a risk moves its financial consequence to another party but does not remove the underlying problem.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      0
    ],
    "explain": "If an insurer pays for lost files, the files are still gone and the residents still wait. For service-related risks, transfer alone is a weak response."
  },
  {
    "id": "pm-41",
    "module": "m06",
    "kind": "single",
    "prompt": "What should come first when choosing a project tool?",
    "options": [
      "How many features the tool lists in its marketing",
      "Which product the biggest competitor is using",
      "Whether a free version exists, regardless of approval",
      "What the project must be able to do, and whether people can access and use the tool"
    ],
    "correct": [
      3
    ],
    "explain": "Start from what the team needs to do and who must use it. Features, popularity and price matter only after fit, access and approval."
  },
  {
    "id": "pm-42",
    "module": "m06",
    "kind": "single",
    "prompt": "What should a card in the Blocked column of a task board show?",
    "options": [
      "The hours each person spent before it stopped",
      "A new due date chosen by the card's owner",
      "The reason it cannot continue and who or what is needed to unblock it",
      "The risk score of the whole project"
    ],
    "correct": [
      2
    ],
    "explain": "A blocked card needs the cause and the help required so the check-in can resolve it quickly. Dates change only through the schedule and change control."
  },
  {
    "id": "pm-43",
    "module": "m06",
    "kind": "single",
    "prompt": "What is the purpose of a definition of done on a task card?",
    "options": [
      "To state clearly when the task counts as finished, in line with the acceptance criteria",
      "To list who attended the planning meeting",
      "To set how many cards may be in progress",
      "To record the date on which the card was created"
    ],
    "correct": [
      0
    ],
    "explain": "The definition of done ends arguments about whether something is finished. It should match the acceptance criteria written in the scope statement."
  },
  {
    "id": "pm-44",
    "module": "m06",
    "kind": "single",
    "prompt": "Which entry belongs in a decision log?",
    "options": [
      "A full transcript of the discussion that led to it",
      "The tasks each team member completed this week",
      "The probability and impact scores for every risk",
      "The date, the decision, who made it, the reason and its effect on the plan"
    ],
    "correct": [
      3
    ],
    "explain": "A decision log is a short record that makes decisions findable later. Transcripts, task lists and risk scores belong elsewhere or nowhere."
  },
  {
    "id": "pm-45",
    "module": "m06",
    "kind": "single",
    "prompt": "Which rule best prevents confusion between versions of project documents?",
    "options": [
      "Each person keeps a personal copy and emails changes at month end",
      "One master copy in a shared location, edited only by the document owner, with version numbers in file names",
      "Files are renamed 'final' and then 'final2' as edits are made",
      "The newest file on any team member's laptop counts as the master"
    ],
    "correct": [
      1
    ],
    "explain": "A single master with a naming pattern and a named owner makes the latest valid copy obvious. Personal copies and vague names produce conflicting versions."
  },
  {
    "id": "pm-46",
    "module": "m06",
    "kind": "scenario",
    "prompt": "The Review column of a team's board has held nine cards for a week, while In progress holds two cards and the team's limit is four. What does this most likely show?",
    "options": [
      "The WIP limit is too high and should be removed",
      "The team is working faster than planned",
      "A bottleneck in checking or sign-off capacity that the board has made visible",
      "The cards in Review should go back to Backlog"
    ],
    "correct": [
      2
    ],
    "explain": "Work piling up in one column shows where flow is blocked, here in review. The board is doing its job by exposing it, and the fix is more review capacity or faster sign-off."
  },
  {
    "id": "pm-47",
    "module": "m06",
    "kind": "scenario",
    "prompt": "A resident's personal details have been pasted into a project spreadsheet in a widely shared folder to make contacting them easier. What should the PM do?",
    "options": [
      "Leave it, because project files are internal anyway",
      "Remove or restrict the personal data, keep only what is needed and follow the organisation's data protection policy",
      "Move the sheet to a WhatsApp group so fewer people open it",
      "Rename the file so that it is harder to find"
    ],
    "correct": [
      1
    ],
    "explain": "Personal information should be shared only with people who need it, and organisations have obligations under applicable privacy and data-protection laws. Hiding the file or moving it to a chat group does not fix the problem."
  },
  {
    "id": "pm-48",
    "module": "m06",
    "kind": "multi",
    "prompt": "Which statements about the daily check-in described in this course are accurate? Select all that apply.",
    "options": [
      "Each person says what they finished, what they will do today and what is blocking them",
      "Blockers are solved afterwards by the people involved, not during the meeting",
      "It runs for an hour so the whole schedule can be reviewed",
      "Only the project manager speaks, to save time",
      "It is short, about ten minutes, and can be standing or on a call"
    ],
    "correct": [
      0,
      1,
      4
    ],
    "explain": "The check-in is brief and structured around finished work, today's plan and blockers. Longer discussions are held separately with the people who are needed."
  },
  {
    "id": "pm-49",
    "module": "m07",
    "kind": "single",
    "prompt": "A stakeholder has low power over the project but high interest in it. How does the power and interest grid suggest treating them?",
    "options": [
      "Keep informed with clear, regular updates and a route for questions",
      "Manage closely by involving them in every decision",
      "Monitor with occasional light-touch updates",
      "Keep satisfied with briefings only at major milestones"
    ],
    "correct": [
      0
    ],
    "explain": "Lower power and higher interest places a stakeholder in the keep-informed group. Residents who use the counter are a typical example."
  },
  {
    "id": "pm-50",
    "module": "m07",
    "kind": "single",
    "prompt": "What must each audience row of a communication plan specify?",
    "options": [
      "Their salary band, job title and office location",
      "The project's overall risk score for that group",
      "Only the date of the last message sent",
      "What the audience needs, the channel, how often it is sent and who sends it"
    ],
    "correct": [
      3
    ],
    "explain": "A communication plan matches message, channel, frequency and sender to each audience, so that nobody is told nothing and nobody is told everything."
  },
  {
    "id": "pm-51",
    "module": "m07",
    "kind": "single",
    "prompt": "Under the definitions used in this course, what does an Amber rating mean?",
    "options": [
      "The baseline will be missed unless the sponsor decides something",
      "The project is on track with no issues",
      "A problem exists that the PM expects to fix within her authority, with a stated action",
      "The team is under pressure but nothing has slipped"
    ],
    "correct": [
      2
    ],
    "explain": "Green is on track, Amber is a problem the PM expects to fix with an action, and Red means the baseline will be missed unless the sponsor decides. Colours must have written meanings."
  },
  {
    "id": "pm-52",
    "module": "m07",
    "kind": "single",
    "prompt": "A work package has BAC CU 400 000. At a review it should be 50% complete but only 40% is complete, and actual spending is CU 190 000. Using CV = EV - AC, what is the cost variance?",
    "options": [
      "CV of -CU 40 000",
      "CV of -CU 30 000",
      "CV of CU 30 000 (favourable)",
      "CV of -CU 10 000"
    ],
    "correct": [
      1
    ],
    "explain": "EV = 40% x CU 400 000 = CU 160 000. CV = EV - AC = 160 000 - 190 000 = -CU 30 000, so the package is over budget for the work done. The -CU 40 000 figure is the schedule variance: 160 000 - 200 000."
  },
  {
    "id": "pm-53",
    "module": "m07",
    "kind": "scenario",
    "prompt": "At a review, a work package shows PV = CU 250 000, EV = CU 200 000 and AC = CU 160 000. Which conclusion is correct?",
    "options": [
      "Under budget for the work done, but behind schedule",
      "Over budget for the work done, and behind schedule",
      "Under budget for the work done, and ahead of schedule",
      "Over budget for the work done, but ahead of schedule"
    ],
    "correct": [
      0
    ],
    "explain": "CPI = 200 000 / 160 000 = 1.25, above 1, so cost is favourable. SPI = 200 000 / 250 000 = 0.80, below 1, so progress is behind plan."
  },
  {
    "id": "pm-54",
    "module": "m07",
    "kind": "scenario",
    "prompt": "A project has BAC CU 900 000. At a review, EV is CU 300 000 and AC is CU 360 000. Using EAC = BAC / CPI, which assumes the cost efficiency so far continues, what is the forecast final cost?",
    "options": [
      "CU 960 000",
      "CU 1 080 000",
      "CU 1 200 000",
      "CU 1 260 000"
    ],
    "correct": [
      1
    ],
    "explain": "CPI = 300 000 / 360 000 = 0.8333. EAC = 900 000 / 0.8333 = CU 1 080 000. The same result comes from BAC x AC / EV = 900 000 x 360 000 / 300 000 = 1 080 000."
  },
  {
    "id": "pm-55",
    "module": "m07",
    "kind": "multi",
    "prompt": "Which items belong in a one-page progress report? Select all that apply.",
    "options": [
      "The overall status with one sentence of explanation",
      "Full minutes of every meeting held this period",
      "Milestones with baseline and forecast dates",
      "Every task's hours broken down by person",
      "Decisions or support needed, and by when"
    ],
    "correct": [
      0,
      2,
      4
    ],
    "explain": "A progress report gives status, milestones, budget, risks and what the reader must decide. Detailed minutes and timesheets are supporting records, not one-page content."
  },
  {
    "id": "pm-56",
    "module": "m07",
    "kind": "truefalse",
    "prompt": "A report that shows Green overall while the team privately knows the project is in serious trouble is acceptable if the team expects to fix it before the next report.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      1
    ],
    "explain": "This is the watermelon report. Sponsors forgive early, honest news with a plan, and rarely forgive problems discovered late. Report the true status with an action."
  },
  {
    "id": "pm-57",
    "module": "m08",
    "kind": "single",
    "prompt": "What is the main purpose of a benefits review held weeks or months after project closure?",
    "options": [
      "To collect final invoices from suppliers",
      "To re-baseline the schedule for the next project",
      "To choose who will manage the next project",
      "To check whether the intended outcome has actually happened"
    ],
    "correct": [
      3
    ],
    "explain": "A project can finish cleanly and still deliver little. A later review asks whether the benefit the sponsor wanted, such as faster service, was achieved."
  },
  {
    "id": "pm-58",
    "module": "m08",
    "kind": "single",
    "prompt": "Which ground rule gives a lessons learned review the best chance of producing change?",
    "options": [
      "Keep it among managers so the team is not distracted",
      "Focus on process and decisions rather than blame, and end with specific actions",
      "Hold it a year after closure so emotions have settled",
      "Record opinions only, since facts can be disputed"
    ],
    "correct": [
      1
    ],
    "explain": "A blame-free, evidence-based review within about two weeks of closure produces honest answers and concrete recommendations with owners."
  },
  {
    "id": "pm-59",
    "module": "m08",
    "kind": "single",
    "prompt": "How should a completion report treat a deliverable that was accepted with open snags?",
    "options": [
      "Leave them out, since acceptance has been signed",
      "Mention them in general terms without owners",
      "List each open item with an owner and a date for resolution",
      "Delay the report until every snag has been cleared"
    ],
    "correct": [
      2
    ],
    "explain": "Honest reports record accepted exceptions with actions and dates. Hiding them, or leaving them vague, invites distrust and leaves them unresolved."
  },
  {
    "id": "pm-60",
    "module": "m08",
    "kind": "single",
    "prompt": "Which lessons learned entry is the most useful for future project managers?",
    "options": [
      "A general reminder to communicate better next time",
      "A specific root cause, a concrete recommendation and an owner or audience for it",
      "The name of the person who made the error",
      "A summary of the entire project schedule"
    ],
    "correct": [
      1
    ],
    "explain": "Useful lessons name what happened, why, what to do differently and who will carry it forward, for example into templates and checklists."
  },
  {
    "id": "pm-61",
    "module": "m08",
    "kind": "scenario",
    "prompt": "A small agency agreed to build a CU 85 000 website under a one-page agreement. The client has kept adding pages by WhatsApp message, and effort now stands at CU 104 000. Which combination would most likely have prevented this?",
    "options": [
      "A scope statement with exclusions, a change process and a decision log",
      "A longer warranty period and a lower hourly rate",
      "A larger team and more weekly progress meetings",
      "A bigger contingency reserve held by the client"
    ],
    "correct": [
      0
    ],
    "explain": "Unwritten additions became unpriced work. A scope statement with exclusions, change requests with costed impact and a decision log would have turned each addition into a visible choice."
  },
  {
    "id": "pm-62",
    "module": "m08",
    "kind": "scenario",
    "prompt": "While assembling a portfolio, you find that the progress report gives contingency remaining as CU 90 000, but your budget and decision log add up to CU 112 000. What is the right next step?",
    "options": [
      "Use the larger figure because it looks better",
      "Delete the contingency line from the report",
      "Round both figures to CU 100 000",
      "Trace the draws in the logs, correct the wrong figure at its source and update the version number"
    ],
    "correct": [
      3
    ],
    "explain": "Numbers must agree across documents. Find which figure is right by tracing each draw, fix it at its source and record the correction in the version history."
  },
  {
    "id": "pm-63",
    "module": "m08",
    "kind": "multi",
    "prompt": "Which are closure activities? Select all that apply.",
    "options": [
      "Obtain sign-off for each deliverable against its acceptance criterion",
      "Reopen the scope to add late requests from stakeholders",
      "Reconcile actual cost to budget and release unused contingency",
      "Delete the risk register to avoid confusion",
      "Archive the final documents in one place"
    ],
    "correct": [
      0,
      2,
      4
    ],
    "explain": "Closure covers acceptance, handover, financial and contract closure, releasing the team and archiving. Adding scope or deleting records works against closure."
  },
  {
    "id": "pm-64",
    "module": "m08",
    "kind": "truefalse",
    "prompt": "Evaluating a project covers only whether it was delivered on time and within budget.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      1
    ],
    "explain": "Evaluation also asks whether the project was worth doing, meaning whether the intended outcome happened. That often needs a benefits review after closure."
  }
];
