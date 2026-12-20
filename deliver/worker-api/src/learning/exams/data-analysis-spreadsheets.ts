import type { ExamQuestion } from "../types.ts";

export const questions: ExamQuestion[] = [
  {
    "id": "data-01",
    "module": "m01",
    "kind": "single",
    "prompt": "In a table of café orders, which of these is a record rather than a field?",
    "options": [
      "The complete row describing order BZC-1017",
      "The column headed UnitPrice",
      "The column headed Region",
      "The rule that Quantity must be a number"
    ],
    "correct": [
      0
    ],
    "explain": "A record is one complete row: everything known about one order. Columns such as UnitPrice and Region are fields, and a rule about types is neither."
  },
  {
    "id": "data-02",
    "module": "m01",
    "kind": "scenario",
    "prompt": "A manager adds up a Revenue column and gets a total far higher than the till reports. She then notices that several order numbers appear on two identical rows. What is the best next step?",
    "options": [
      "Keep each order number once, then recalculate the total",
      "Convert every text value to capital letters, then recalculate",
      "Fill the odd rows with the column average, then recalculate",
      "Replace all prices with the till's figures, then recalculate"
    ],
    "correct": [
      0
    ],
    "explain": "Repeated identical orders are a duplication problem and they inflate totals. Keeping each OrderID once fixes it. Changing case, filling averages or replacing prices addresses problems that are not present."
  },
  {
    "id": "data-03",
    "module": "m01",
    "kind": "truefalse",
    "prompt": "True or false: a column of phone numbers is better treated as text than as numbers, because you will never add or average phone numbers.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      0
    ],
    "explain": "Identifiers such as phone numbers and order numbers are labels. Storing them as text also stops leading zeros being dropped."
  },
  {
    "id": "data-04",
    "module": "m02",
    "kind": "single",
    "prompt": "Which reference describes every UnitPrice value in rows 2 to 125 of the café file, where UnitPrice is column G?",
    "options": [
      "G2:H125",
      "G2:G125",
      "F2:G125",
      "A2:G125"
    ],
    "correct": [
      1
    ],
    "explain": "A range is written first cell, colon, last cell. UnitPrice is column G, so G2:G125 covers exactly those prices. The other ranges include other columns."
  },
  {
    "id": "data-05",
    "module": "m02",
    "kind": "single",
    "prompt": "A cell contains the result of 8542/110 and is formatted to show no decimal places. What is true?",
    "options": [
      "It shows 78 while still storing 77.6545...",
      "It shows 78 and now stores exactly 78",
      "It shows 77.65 because formats keep two decimals",
      "It shows an error because the result is not a whole number"
    ],
    "correct": [
      0
    ],
    "explain": "Formatting changes only what you see. The stored value keeps its decimals, and formulas that use the cell use the full value."
  },
  {
    "id": "data-06",
    "module": "m02",
    "kind": "scenario",
    "prompt": "An analyst imports 60 prices in G2:G61. `=COUNT(G2:G61)` returns 52, and `=SUM(G2:G61)` looks too low. What is the most likely explanation?",
    "options": [
      "Eight of the prices are stored as text",
      "Eight rows are hidden by a filter",
      "The sheet has a circular reference",
      "The workbook contains too many sheets"
    ],
    "correct": [
      0
    ],
    "explain": "COUNT and SUM only handle true numbers. When COUNT is lower than the number of filled cells, some values are stored as text and are being ignored."
  },
  {
    "id": "data-07",
    "module": "m03",
    "kind": "single",
    "prompt": "Which file type stores only the values, with no formulas, formatting or extra sheets?",
    "options": [
      "An .xlsx workbook",
      "An .ods spreadsheet",
      "A CSV file",
      "A shared Google Sheets file"
    ],
    "correct": [
      2
    ],
    "explain": "A CSV is plain text with values separated by commas. Workbooks in .xlsx or .ods can hold formulas, formatting and several sheets."
  },
  {
    "id": "data-08",
    "module": "m03",
    "kind": "multi",
    "prompt": "Select all that apply. A colleague opens your workbook and sees a name error for a function you used. Which are plausible causes?",
    "options": [
      "Their header row is frozen",
      "Their program version does not include that function",
      "Their dates are in year-month-day order",
      "The function is named or supported differently in their program"
    ],
    "correct": [
      1,
      3
    ],
    "explain": "Function availability and naming vary between programs and versions. A frozen header and a date order have no effect on whether a function is recognised."
  },
  {
    "id": "data-09",
    "module": "m03",
    "kind": "single",
    "prompt": "Which layout keeps a dataset safe for sorting, filtering and PivotTables?",
    "options": [
      "A title row, a blank row, then a header, with weekly totals between the records",
      "Merged cells across the top to show each month, then the records underneath",
      "Each month's sales placed in separate groups of columns beside each other",
      "One header row followed by an unbroken block of records, with no totals inside it"
    ],
    "correct": [
      3
    ],
    "explain": "Tools like sorting and PivotTables assume a clean block with one header and one record per row. Titles, blanks, merged cells and embedded totals break that assumption."
  },
  {
    "id": "data-10",
    "module": "m04",
    "kind": "scenario",
    "prompt": "A sales export has 200 data rows beneath the header. Six rows are entirely blank, and in the remaining rows 11 OrderIDs are repeats of an earlier identical row. How many orders remain after cleaning?",
    "options": [
      "194",
      "183",
      "189",
      "211"
    ],
    "correct": [
      1
    ],
    "explain": "Removing 6 blank rows leaves 194 rows. Removing 11 repeats leaves 183 distinct orders. The other figures skip a step or add instead of subtracting."
  },
  {
    "id": "data-11",
    "module": "m04",
    "kind": "single",
    "prompt": "Cell C2 contains \" north region \" with a space at each end. Which formula returns the clean text North region?",
    "options": [
      "=TRIM(C2)",
      "=UPPER(C2)",
      "=PROPER(C2)",
      "=PROPER(TRIM(C2))"
    ],
    "correct": [
      3
    ],
    "explain": "TRIM removes the surrounding spaces and PROPER fixes the capitals. TRIM alone leaves lower case, UPPER gives capitals only, and PROPER alone keeps the spaces."
  },
  {
    "id": "data-12",
    "module": "m04",
    "kind": "multi",
    "prompt": "Select all that apply. Which practices should you follow before cleaning a dataset someone gave you?",
    "options": [
      "Overwrite the original file so only one version exists",
      "Keep an untouched copy of the raw data on its own sheet",
      "Record row counts before and after each cleaning step",
      "Delete any row that looks odd without checking it"
    ],
    "correct": [
      1,
      2
    ],
    "explain": "An untouched raw copy and a count log let you prove and reverse your steps. Overwriting the original or deleting unchecked rows destroys evidence and may remove real data."
  },
  {
    "id": "data-13",
    "module": "m05",
    "kind": "scenario",
    "prompt": "Cell L1 holds a service fee of 0.1, I2 holds 76 and I3 holds 38. In J2 you type `=I2*L1` and fill the formula down to J3. L2 is empty. What does J3 show?",
    "options": [
      "3.8",
      "0",
      "7.6",
      "#REF!"
    ],
    "correct": [
      1
    ],
    "explain": "The relative reference L1 slides to L2 in the next row, so J3 becomes =I3*L2. An empty cell counts as 0, so the result is 0. Locking the fee with $L$1 would have given 3.8."
  },
  {
    "id": "data-14",
    "module": "m05",
    "kind": "single",
    "prompt": "Categories are in E2:E111 and Revenue is in I2:I111. Which formula returns total revenue for Tea orders?",
    "options": [
      "=SUMIF(I2:I111,\"Tea\",E2:E111)",
      "=COUNTIF(E2:E111,\"Tea\")",
      "=SUMIF(E2:E111,\"Tea\",I2:I111)",
      "=SUM(E2:E111,\"Tea\")"
    ],
    "correct": [
      2
    ],
    "explain": "SUMIF takes the range to test, the criterion, then the range to add. Swapping the ranges tests revenue for the word Tea, and COUNTIF counts orders instead of adding revenue. On the clean café data this returns CU 1,360."
  },
  {
    "id": "data-15",
    "module": "m05",
    "kind": "scenario",
    "prompt": "On the clean café data, a manager wants the number of Light meals orders placed in March 2026. Category is in E2:E111 and real dates are in B2:B111. Which formula answers her question?",
    "options": [
      "=COUNTIF(E2:E111,\"Light meals\")",
      "=SUMIFS(I2:I111,E2:E111,\"Light meals\",B2:B111,\">=\"&DATE(2026,3,1))",
      "=COUNTIFS(E2:E111,\"Light meals\",B2:B111,\"March\")",
      "=COUNTIFS(E2:E111,\"Light meals\",B2:B111,\">=\"&DATE(2026,3,1),B2:B111,\"<\"&DATE(2026,4,1))"
    ],
    "correct": [
      3
    ],
    "explain": "COUNTIFS applies several conditions: the category and a date range covering March. The first option ignores the month, the second adds revenue instead of counting orders, and the third compares real dates with the word March, which never matches. The correct formula returns 8 on the clean data."
  },
  {
    "id": "data-16",
    "module": "m06",
    "kind": "single",
    "prompt": "A PivotTable is built from the cleaned café data with Region in Rows and Count of OrderID in Values. What does the North region row show?",
    "options": [
      "32",
      "2,712",
      "35",
      "77.49"
    ],
    "correct": [
      2
    ],
    "explain": "Count of OrderID gives the number of orders: 35 for North region. CU 2,712 is its revenue, and 32 is what an untrimmed COUNTIF returns when stray spaces remain."
  },
  {
    "id": "data-17",
    "module": "m06",
    "kind": "scenario",
    "prompt": "A manager filters the clean café data to show only East region. The plain `=SUM(I2:I111)` under the data still shows 8542. Which formula gives the total of the visible rows, and what does it return?",
    "options": [
      "=SUM(I2:I111), which returns 2555 once the filter is applied",
      "=SUBTOTAL(9,I2:I111), which still returns 8542 because it counts hidden rows",
      "=COUNT(I2:I111), which returns 2555",
      "=SUBTOTAL(9,I2:I111), which returns 2555"
    ],
    "correct": [
      3
    ],
    "explain": "SUM includes hidden rows, whereas SUBTOTAL with the summing option ignores rows hidden by a filter. East region's revenue is CU 2,555. COUNT would give a number of orders, not a total."
  },
  {
    "id": "data-18",
    "module": "m06",
    "kind": "single",
    "prompt": "Which PivotTable layout best answers \"how many orders of each category were placed in each month?\"",
    "options": [
      "Rows: SalesRep; Values: Average of UnitPrice",
      "Rows: Month; Columns: Category; Values: Count of OrderID",
      "Rows: OrderID; Values: Sum of Revenue",
      "Rows: Region; Values: Sum of Quantity"
    ],
    "correct": [
      1
    ],
    "explain": "Months down the side and categories across the top, counting OrderID, produce a grid whose cells are order counts. The other layouts summarise different fields."
  },
  {
    "id": "data-19",
    "module": "m07",
    "kind": "single",
    "prompt": "Which is the weakest choice for showing units sold for each of the café's thirteen products?",
    "options": [
      "A sorted horizontal bar chart",
      "A sorted column chart",
      "A pie chart with thirteen slices",
      "A bar chart with each bar labelled with its value"
    ],
    "correct": [
      2
    ],
    "explain": "Thirteen thin pie slices cannot be compared easily and need a long legend. Sorted bars let the reader rank products at a glance."
  },
  {
    "id": "data-20",
    "module": "m07",
    "kind": "scenario",
    "prompt": "A manager's column chart of revenue by region starts its value axis at CU 2,500, so North region (CU 2,712) looks nearly three times as tall as South region (CU 2,579). What is the best fix?",
    "options": [
      "Make the chart 3D so the difference looks more natural",
      "Replace the columns with a pie of four slices",
      "Make the title bolder so readers notice the gap",
      "Start the value axis at zero so column heights match the values"
    ],
    "correct": [
      3
    ],
    "explain": "Truncating a bar axis exaggerates a gap of about 5%. Starting at zero makes column length proportional to value. 3D, a pie or a bolder title do not correct the distortion."
  },
  {
    "id": "data-21",
    "module": "m07",
    "kind": "truefalse",
    "prompt": "True or false: if a scatter chart shows two measures rising together, that proves one of them causes the other.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      1
    ],
    "explain": "A scatter chart shows association. Two measures can rise together because of a third factor, or by coincidence, so further evidence is needed for a claim about cause."
  },
  {
    "id": "data-22",
    "module": "m08",
    "kind": "single",
    "prompt": "Your finding is that one branch earns far less than the others. Which opening sentence best suits a busy reader?",
    "options": [
      "This report describes how the raw data was received and cleaned.",
      "The café has four branches, and sales were recorded from January to March.",
      "West region earned CU 696 from 12 orders, far below each of the other three branches, which each earned over CU 2,500.",
      "Many interesting patterns appear in the data, as the charts below show."
    ],
    "correct": [
      2
    ],
    "explain": "A good opening states the answer with the key numbers. The other options describe background, method or promise patterns without saying what was found."
  },
  {
    "id": "data-23",
    "module": "m08",
    "kind": "single",
    "prompt": "An analyst's four region totals add up to CU 8,542, but her four category totals add up to CU 8,610. What is the most sensible conclusion?",
    "options": [
      "Different breakdowns often total different amounts, so nothing is wrong",
      "The difference is rounding and can be ignored",
      "One of the summaries or its source range contains an error that must be found",
      "The larger total should be reported because it is more cautious"
    ],
    "correct": [
      2
    ],
    "explain": "Two complete breakdowns of the same data must reach the same total. A mismatch means a range, a filter or a cleaning step differs, and it should be traced before reporting."
  },
  {
    "id": "data-24",
    "module": "m08",
    "kind": "multi",
    "prompt": "Select all that apply. Monthly revenue in the cleaned café data was CU 2,344, CU 2,904 and CU 3,294 for January to March, and Cappuccino sold the most units (55). Which statements are fully supported by the data?",
    "options": [
      "Revenue was higher in each month than in the month before",
      "A promotion in February caused the rise in revenue",
      "April revenue will exceed CU 3,294",
      "Cappuccino sold more units than any other product"
    ],
    "correct": [
      0,
      3
    ],
    "explain": "The first and last statements describe what the data shows. A cause for the rise and a forecast for April are interpretations that the file cannot confirm."
  },
  {
    "id": "data-25",
    "module": "m09",
    "kind": "single",
    "prompt": "A dashboard KPI uses `=COUNTA(Clean!A2:A111)` to count orders. A colleague then pastes 20 new orders into rows 112 to 131. What does the KPI show?",
    "options": [
      "130, because COUNTA follows the whole sheet",
      "110, because the formula's range stops at row 111",
      "#REF!, because the range has changed",
      "20, because it counts only the newest rows"
    ],
    "correct": [
      1
    ],
    "explain": "A fixed range only covers the rows it names. New rows outside it are ignored, which is why dashboards should use a table or a range that grows with the data."
  },
  {
    "id": "data-26",
    "module": "m09",
    "kind": "single",
    "prompt": "A dashboard built on the clean café data has its region selector set to East region. Which KPI figures should it show for revenue and number of orders?",
    "options": [
      "CU 2,555 and 110",
      "CU 2,579 and 33",
      "CU 8,542 and 30",
      "CU 2,555 and 30"
    ],
    "correct": [
      3
    ],
    "explain": "East region's revenue is CU 2,555 from 30 orders. CU 2,579 and 33 belong to South region, and mixing East region's figures with the all-region totals means the selector is not applied to every KPI."
  },
  {
    "id": "data-27",
    "module": "m09",
    "kind": "truefalse",
    "prompt": "True or false: a dashboard built on data that still contains repeated orders will show inflated figures even if every formula is written correctly.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      0
    ],
    "explain": "Formulas faithfully process whatever data they are given. Repeated records add their revenue twice, so the KPIs are too high even though the formulas are correct."
  },
  {
    "id": "data-28",
    "module": "m10",
    "kind": "single",
    "prompt": "Which order of steps is correct when preparing a downloaded sales file for analysis?",
    "options": [
      "Add Revenue, remove duplicates, fix Region spellings, then remove blank rows",
      "Remove duplicates, add Revenue, back up the file, then fix Region spellings",
      "Fix Region spellings, add Revenue, back up the file, then remove blank rows",
      "Back up the raw data, remove blank rows, keep each OrderID once, fix Region spellings, then add Revenue"
    ],
    "correct": [
      3
    ],
    "explain": "Protect the raw data first, then remove blank rows, then repeated orders, then standardise text, and only then calculate. Each step prevents the next from being confused by earlier problems."
  },
  {
    "id": "data-29",
    "module": "m10",
    "kind": "single",
    "prompt": "On the cleaned practice file, Bakery revenue is CU 1,338 and total revenue is CU 8,542. Which gives Bakery's share of total revenue?",
    "options": [
      "1,338 / 110, about CU 12.16",
      "1,338 / 9,152, about 14.6%",
      "1,338 / 8,542, about 15.7%",
      "23 / 110, about 20.9%"
    ],
    "correct": [
      2
    ],
    "explain": "A revenue share divides the category's revenue by total revenue from the cleaned data. Using the inflated total of CU 9,152 or an order count answers a different question."
  },
  {
    "id": "data-30",
    "module": "m10",
    "kind": "single",
    "prompt": "Which method correctly finds the number of Coffee orders placed in February?",
    "options": [
      "Sum Quantity for Coffee across the whole file",
      "Count the cleaned rows where Category is Coffee and the date falls in February",
      "Count the cleaned rows whose date falls in February, whatever the category",
      "Sum Revenue for Coffee rows dated in February"
    ],
    "correct": [
      1
    ],
    "explain": "Orders are counted as rows, and both conditions apply: the category and the month. On the practice file the answer is 12. The other methods count units or revenue, or ignore a condition."
  },
  {
    "id": "data-31",
    "module": "m01",
    "kind": "single",
    "prompt": "A manager asks for a spreadsheet showing whether a new delivery service is improving. Which question is the best starting point?",
    "options": [
      "Which delivery service has the most colourful logo?",
      "How many deliveries were completed on time each week before and after launch?",
      "Which staff member likes the service most?",
      "How many rows can Excel hold? "
    ],
    "correct": [
      1
    ],
    "explain": "A useful analysis question names an observable outcome and a comparison period. On-time deliveries per week can be measured before and after launch; the other options do not answer whether service improved. Data quality also depends on using a consistent definition of on-time delivery."
  },
  {
    "id": "data-32",
    "module": "m01",
    "kind": "single",
    "prompt": "A clinic administrator is asked to report the average waiting time, but the file contains patient names, phone numbers, appointment dates and waiting minutes. What should she do before sharing the analysis?",
    "options": [
      "Send the full file to everyone who requested the average",
      "Copy the names into the chart so the figures can be checked",
      "Remove or exclude direct identifiers and share only the minimum aggregated information needed",
      "Upload the raw file to a public spreadsheet so colleagues can collaborate"
    ],
    "correct": [
      2
    ],
    "explain": "The question can be answered with waiting-time measures, not patient identities. Minimising and aggregating the data reduces privacy exposure while retaining the information needed for the report."
  },
  {
    "id": "data-33",
    "module": "m01",
    "kind": "truefalse",
    "prompt": "True or false: a large dataset is automatically reliable, even when its source, definitions and collection method are unknown.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      1
    ],
    "explain": "Volume does not establish quality. Without a known source, consistent definitions and a credible collection method, a large dataset can still be incomplete, biased or inaccurate."
  },
  {
    "id": "data-34",
    "module": "m02",
    "kind": "single",
    "prompt": "Cell B1 contains a tax rate. You copy a formula in C2 down the column and need every row to keep using B1. Which reference should the formula use for the tax rate?",
    "options": [
      "B1",
      "$B$1",
      "B$2",
      "$C$2"
    ],
    "correct": [
      1
    ],
    "explain": "An absolute reference locks both the column and row. $B$1 continues to point to the tax-rate cell when the formula is filled down or across."
  },
  {
    "id": "data-35",
    "module": "m02",
    "kind": "single",
    "prompt": "A workbook shows #DIV/0! in a conversion-rate column. The formula divides completed orders by enquiries. What should you check first?",
    "options": [
      "Whether the enquiry count in that row is zero or blank",
      "Whether the column is formatted as currency",
      "Whether the worksheet tab is a different colour",
      "Whether the file was saved as .xlsx"
    ],
    "correct": [
      0
    ],
    "explain": "#DIV/0! indicates a division by zero. Check the denominator for a zero or missing enquiry count, then decide how the report should represent a rate that cannot be calculated."
  },
  {
    "id": "data-36",
    "module": "m02",
    "kind": "multi",
    "prompt": "Select all that apply. Which practices make spreadsheet formulas easier to maintain and audit?",
    "options": [
      "Use clear, consistent column headings",
      "Replace formulas with typed results without recording the change",
      "Keep input values separate from calculated outputs where practical",
      "Use a formula pattern consistently and document unusual assumptions"
    ],
    "correct": [0,2,3],
    "explain": "Clear headings, separated inputs and outputs, and consistent documented formulas make a workbook easier to review. Replacing formulas with unexplained hard-coded results removes traceability."
  },
  {
    "id": "data-37",
    "module": "m03",
    "kind": "single",
    "prompt": "A colleague must send a spreadsheet to a partner who only needs the final table values and not the formulas or formatting. Which export is most suitable?",
    "options": [
      "CSV",
      "A macro-enabled workbook",
      "A screenshot of the worksheet",
      "A PDF containing every worksheet"
    ],
    "correct": [
      0
    ],
    "explain": "CSV is a plain-text tabular export of values. It does not preserve formulas, formatting, multiple sheets or workbook features, which is appropriate when the recipient needs only the data."
  },
  {
    "id": "data-38",
    "module": "m03",
    "kind": "scenario",
    "prompt": "A team uses Excel, Google Sheets and LibreOffice Calc. A workbook contains a function that works in one program but returns an unsupported-function error in another. What is the most reliable response?",
    "options": [
      "Assume the other user's computer is broken",
      "Check function and feature compatibility, then use a supported equivalent or agree on one application",
      "Rename the worksheet tab",
      "Convert every number to text"
    ],
    "correct": [
      1
    ],
    "explain": "Spreadsheet programs overlap but do not support every function or feature identically. Check the target application and version, then test a compatible formula or standardise the tool."
  },
  {
    "id": "data-39",
    "module": "m03",
    "kind": "truefalse",
    "prompt": "True or false: changing a cell's number format from date to general necessarily changes the underlying stored value.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      1
    ],
    "explain": "A number format changes how a value is displayed, not the stored value itself. A spreadsheet date is commonly stored as a serial number, so changing the format can reveal that underlying number."
  },
  {
    "id": "data-40",
    "module": "m04",
    "kind": "single",
    "prompt": "Two customer rows have the same name and phone number but different OrderIDs and purchase dates. What should you do before removing either row as a duplicate?",
    "options": [
      "Delete one because the customer details match",
      "Sort the names and delete adjacent rows",
      "Check the intended definition of a duplicate and compare the transaction identifiers and dates",
      "Keep only the row with the larger purchase amount"
    ],
    "correct": [
      2
    ],
    "explain": "A duplicate is defined by the record's business meaning, not by one repeated field. These may be two legitimate purchases by the same customer, so OrderID and transaction date must be considered."
  },
  {
    "id": "data-41",
    "module": "m04",
    "kind": "scenario",
    "prompt": "A list of imported place names still contains inconsistent spacing after TRIM is applied. Some values contain non-breaking spaces copied from a web page. What is the best next step?",
    "options": [
      "Use a controlled replacement or cleanup formula for the non-breaking-space character, then verify the results",
      "Delete every place name containing a space",
      "Convert the entire column to numbers",
      "Sort the column and assume identical names will become equal"
    ],
    "correct": [
      0
    ],
    "explain": "TRIM may not remove every character that looks like a space. Replace the non-breaking-space character explicitly, then inspect distinct values and compare counts before using the cleaned field."
  },
  {
    "id": "data-42",
    "module": "m04",
    "kind": "multi",
    "prompt": "Select all that apply. Which checks help confirm that a cleaning process has not silently damaged the dataset?",
    "options": [
      "Compare row counts before and after each documented step",
      "Keep the original raw data unchanged",
      "Check distinct values and sample records after standardisation",
      "Delete the cleaning log once the final totals look plausible"
    ],
    "correct": [0,1,2],
    "explain": "Counts, an untouched source and spot checks provide evidence that each transformation did what was intended. Deleting the log removes the audit trail precisely when it may be needed."
  },
  {
    "id": "data-43",
    "module": "m05",
    "kind": "single",
    "prompt": "A sales table has a Status column in D and an Amount column in E. Which formula totals Amount only for rows where Status is Paid?",
    "options": [
      "=COUNTIF(D2:D100,\"Paid\")",
      "=SUMIF(D2:D100,\"Paid\",E2:E100)",
      "=SUM(E2:E100,\"Paid\")",
      "=IF(D2:D100=\"Paid\",E2:E100)"
    ],
    "correct": [
      1
    ],
    "explain": "SUMIF tests the Status range against Paid and adds the corresponding Amount values. COUNTIF returns a count, while the other formulas do not perform the required conditional sum."
  },
  {
    "id": "data-44",
    "module": "m05",
    "kind": "scenario",
    "prompt": "A lookup formula returns #N/A for a product code that appears to be present in the reference table. What should you investigate first?",
    "options": [
      "Whether the cell font is bold",
      "Whether the code contains leading or trailing spaces, different data types or a genuine spelling difference",
      "Whether the workbook has more than one worksheet",
      "Whether the column width is too narrow"
    ],
    "correct": [
      1
    ],
    "explain": "A lookup requires matching keys. Hidden spaces, a number stored as text, or a different code can make two values look alike while remaining unequal to the formula."
  },
  {
    "id": "data-45",
    "module": "m05",
    "kind": "multi",
    "prompt": "Select all that apply. Which statements about formula references are correct when copying a formula?",
    "options": [
      "A relative reference changes position as the formula is copied",
      "An absolute reference such as $A$1 stays fixed",
      "A mixed reference such as A$1 locks the row but allows the column to change",
      "Every reference becomes absolute automatically when copied"
    ],
    "correct": [0,1,2],
    "explain": "Relative references adjust with the copied formula. Absolute references lock both dimensions, while mixed references lock only the marked row or column."
  },
  {
    "id": "data-46",
    "module": "m06",
    "kind": "single",
    "prompt": "A manager wants to sort sales first by Region alphabetically and then by Revenue from highest to lowest within each region. Which method is appropriate?",
    "options": [
      "Sort the entire table by Region, then apply a second-level sort by Revenue",
      "Sort only the Region column and leave the other columns untouched",
      "Sort Revenue ascending and then manually move the rows",
      "Use Find and Replace on the Region field"
    ],
    "correct": [
      0
    ],
    "explain": "A multi-level sort applies ordered keys to complete records. Sorting only one column can detach values from their rows and corrupt the dataset."
  },
  {
    "id": "data-47",
    "module": "m06",
    "kind": "scenario",
    "prompt": "A PivotTable shows Count of OrderID as 1 for every product, even though some products have many orders. What is the likely issue?",
    "options": [
      "The PivotTable is counting a unique identifier in a way that does not match the intended measure, or the field placement/source needs checking",
      "The chart colour palette is incorrect",
      "The worksheet zoom is too high",
      "The source file has been saved with a new name"
    ],
    "correct": [
      0
    ],
    "explain": "A count of OrderID should count nonblank order records in each product group. If every result is one, inspect the row grouping, value field, source range and whether the data has been grouped at the wrong grain."
  },
  {
    "id": "data-48",
    "module": "m06",
    "kind": "truefalse",
    "prompt": "True or false: a PivotTable can summarise the same numeric field using different calculations, such as Sum, Count or Average, depending on the question.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      0
    ],
    "explain": "The Values area can summarise a field in different ways. The correct choice depends on the question: revenue may be summed, order IDs counted and unit prices averaged."
  },
  {
    "id": "data-49",
    "module": "m07",
    "kind": "single",
    "prompt": "A report compares monthly revenue across twelve months and needs to make the direction of change easy to see. Which chart is usually the clearest starting point?",
    "options": [
      "A line chart with months in chronological order",
      "A pie chart with twelve slices",
      "A 3D doughnut chart",
      "A word cloud of month names"
    ],
    "correct": [
      0
    ],
    "explain": "A line chart makes a time trend visible across ordered periods. Pie slices are poor for comparing many sequential values and do not show direction as clearly."
  },
  {
    "id": "data-50",
    "module": "m07",
    "kind": "scenario",
    "prompt": "A chart compares the number of complaints across branches, but one branch handled twice as many customers as another. What additional measure would make the comparison fairer?",
    "options": [
      "The total number of spreadsheet rows",
      "Complaints per 1,000 customers or another suitable exposure-adjusted rate",
      "The branch names in uppercase",
      "The number of colours used in the chart"
    ],
    "correct": [
      1
    ],
    "explain": "Raw counts ignore differences in customer volume. A rate with a clear denominator gives a more meaningful comparison, provided the underlying period and population are consistent."
  },
  {
    "id": "data-51",
    "module": "m07",
    "kind": "multi",
    "prompt": "Select all that apply. Which choices improve the accessibility and interpretability of a chart?",
    "options": [
      "Use a descriptive title that states the measure and period",
      "Rely on colour alone to distinguish every series",
      "Label axes and units clearly",
      "Use sufficient contrast and add direct labels or patterns where useful"
    ],
    "correct": [0,2,3],
    "explain": "A descriptive title, clear units, adequate contrast and labels help readers interpret the chart. Colour alone can exclude readers and makes series harder to distinguish."
  },
  {
    "id": "data-52",
    "module": "m08",
    "kind": "single",
    "prompt": "A report uses data from only 18 survey responses collected from volunteers. Which limitation should be stated?",
    "options": [
      "The results necessarily represent every customer",
      "The sample is small and self-selected, so it may not represent the wider customer population",
      "The data cannot be summarised in any way",
      "The sample size proves that the survey questions were unbiased"
    ],
    "correct": [
      1
    ],
    "explain": "A small volunteer sample can still provide useful feedback, but it is vulnerable to self-selection and sampling bias. The report should avoid generalising to all customers."
  },
  {
    "id": "data-53",
    "module": "m08",
    "kind": "scenario",
    "prompt": "A report total changes after a colleague corrects several source records. What should the analyst do before circulating the revised report?",
    "options": [
      "Overwrite the previous report without a note",
      "Change the chart title only",
      "Recalculate and reconcile affected outputs, update the version/date and explain the material change",
      "Keep the old total because it was already approved"
    ],
    "correct": [
      2
    ],
    "explain": "Corrected source data can affect formulas, charts and conclusions. Recheck dependent outputs, reconcile totals and identify the revised version so readers do not rely on stale figures."
  },
  {
    "id": "data-54",
    "module": "m08",
    "kind": "multi",
    "prompt": "Select all that apply. Which statements keep a report honest about what the data can support?",
    "options": [
      "Separate observed results from possible explanations",
      "State the period, source and important exclusions",
      "Present an association as proof of cause whenever the chart looks clear",
      "Identify missing data or other limitations that could change interpretation"
    ],
    "correct": [0,1,3],
    "explain": "A sound report distinguishes observation from explanation, documents scope and flags limitations. A chart alone does not establish causation."
  },
  {
    "id": "data-55",
    "module": "m09",
    "kind": "single",
    "prompt": "A dashboard's month selector changes the chart but not the revenue KPI. What should be checked?",
    "options": [
      "Whether the KPI formula also refers to the selector or its selected criteria",
      "Whether the dashboard title is centred",
      "Whether the chart has a legend",
      "Whether the worksheet tab is coloured"
    ],
    "correct": [
      0
    ],
    "explain": "Every dependent KPI must use the selected filter criteria. If the chart responds but the KPI does not, the KPI formula or named range is not connected to the selector."
  },
  {
    "id": "data-56",
    "module": "m09",
    "kind": "scenario",
    "prompt": "A dashboard's total revenue is correct immediately after refresh but becomes wrong when new rows are added next month. What is the most likely design weakness?",
    "options": [
      "The workbook uses a table or dynamic range",
      "The formulas reference a fixed range that excludes newly added records",
      "The report uses a descriptive title",
      "The dashboard has too few colours"
    ],
    "correct": [
      1
    ],
    "explain": "Fixed ranges can omit new records. An Excel table or another properly designed dynamic source expands with the data, and the dashboard should be refreshed and checked after additions."
  },
  {
    "id": "data-57",
    "module": "m09",
    "kind": "truefalse",
    "prompt": "True or false: a dashboard should make its audience, reporting period and key measures clear without requiring the viewer to inspect the source workbook first.",
    "options": [
      "True",
      "False"
    ],
    "correct": [
      0
    ],
    "explain": "A dashboard is a decision-support view. Clear audience, period, definitions and labels let readers interpret the measures without guessing how the workbook was built."
  },
  {
    "id": "data-58",
    "module": "m10",
    "kind": "scenario",
    "prompt": "You receive a monthly sales export with blank rows, repeated transaction IDs, inconsistent branch names and revenue stored as text. Which sequence is safest?",
    "options": [
      "Calculate totals first, delete the raw file, then fix the branch names",
      "Preserve the raw file, inspect the fields, remove verified blanks and duplicates, standardise names, convert and validate numeric values, then analyse",
      "Sort each column separately, then build a chart",
      "Replace missing revenue with zero without checking why it is missing"
    ],
    "correct": [
      1
    ],
    "explain": "The workflow protects the source, checks the record structure and cleans one issue at a time before calculation. Replacing missing values without investigation or sorting columns separately can damage the evidence."
  },
  {
    "id": "data-59",
    "module": "m10",
    "kind": "single",
    "prompt": "After building a dashboard, which independent check gives the strongest confidence that its headline revenue KPI is correct?",
    "options": [
      "Compare it with a separately calculated total from the cleaned source using a different method or summary",
      "Make the KPI font larger",
      "Copy the KPI into a second cell using the same formula",
      "Hide the source data sheet"
    ],
    "correct": [
      0
    ],
    "explain": "An independent reconciliation is stronger than repeating the same formula. Compare the KPI with a separately produced total and investigate any difference before publishing."
  },
  {
    "id": "data-60",
    "module": "m10",
    "kind": "multi",
    "prompt": "Select all that apply. Before handing a spreadsheet analysis to a manager, which final checks are appropriate?",
    "options": [
      "Confirm that formulas include the full current dataset",
      "Check that filters and selectors produce consistent totals",
      "Remove labels and definitions so the dashboard looks cleaner",
      "Record the reporting period, source and material limitations"
    ],
    "correct": [0,1,3],
    "explain": "A reliable handover confirms coverage, checks interactive filters and documents the period, source and caveats. Removing definitions makes the dashboard less interpretable."
  }
];
