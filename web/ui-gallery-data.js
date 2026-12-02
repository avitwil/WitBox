// Examples for the WitUI gallery (/ui-gallery.html): every element, in Hebrew and in English.
const EXAMPLES = [
  { id: 'weather', lang: 'he', title: 'מזג אוויר', src: `weather "23°" partly place="תל אביב" cond="מעונן חלקית" hi="25°" lo="17°" rain="10%" wind="14 קמ״ש" hours=[["12","23°","partly"],["15","25°","sun"],["18","22°","sun"],["21","19°","moon"],["00","18°","cloud"]] days=[["ה׳","24°","16°","sun"],["ו׳","21°","15°","rain"],["ש׳","19°","14°","rain"],["א׳","22°","15°","partly"]]` },
  { id: 'kpi', lang: 'he', title: 'מדדים', src: `card "סיכום חודש נובמבר" sub="מול אוקטובר" icon=chart
  stats 2
    stat "₪18,420" "הכנסות" delta=+12% spark=[12,14,13,17,16,19,22]
    stat "₪7,310" "הוצאות" delta=+4% invert spark=[9,8,9,10,9,11,10]
    stat 86 "הזמנות" delta=-3
    stat "4.8" "דירוג ממוצע" icon=star tone=ok
  progress 72 "יעד רבעוני"
  note "ההוצאות על שיווק עלו ב־18%. כדאי לבדוק את קמפיין החגים." tone=warn` },
  { id: 'charts', lang: 'he', title: 'גרפים', src: `card "מכירות לפי יום"
  tabs
    tab "עמודות"
      chart bar [["א",12],["ב",18],["ג",9],["ד",22],["ה",17],["ו",6]] unit="₪K"
    tab "קו"
      chart area [["ינו",40,32],["פבר",48,35],["מרץ",45,41],["אפר",60,44],["מאי",72,50],["יוני",68,58]] series=["השנה","אשתקד"]
    tab "חלוקה"
      chart donut [["אתר",52],["חנות",28],["טלפון",14],["אחר",6]] label="ערוצים"` },
  { id: 'compare', lang: 'he', title: 'השוואה', src: `card "השוואת מחשבים ניידים" icon=search
  compare ["", "Air 13", "Pro 14", "XPS 13"] [["מחיר","₪4,990","₪8,490","₪5,700"],["משקל","1.24 ק״ג","1.55 ק״ג","1.19 ק״ג"],["סוללה","18 ש׳","22 ש׳","14 ש׳"],["מסך OLED",false,true,true],["מתאים לך",["כן","ok"],["יקר","warn"],["כן","ok"]]] best=1
  proscons pros=["קל ושקט","סוללה ליום שלם","המחיר הטוב ביותר"] cons=["רק שתי יציאות","מסך 60Hz"]
  buttons
    btn "הזמן את ה־Air 13" say="תזמין לי את ה־Air 13" primary
    btn "עוד אפשרויות" say="תראה לי עוד מחשבים עד 6,000 ₪"` },
  { id: 'steps', lang: 'he', title: 'שלבים ורשימות', src: `card "הזמנה #4821" sub="משלוח עד הבית" badge="בדרך" tone=info
  steps current=3
    step "ההזמנה התקבלה" "יום א׳, 09:12"
    step "נארזה במחסן" "יום א׳, 14:40"
    step "יצאה לחלוקה" "היום, 08:05"
    step "נמסרה"
  list
    item "אוזניות אלחוטיות" "שחור · יחידה 1" value="₪349" icon=music
    item "כבל טעינה" "2 מטר" value="₪49" icon=bolt
  kv "סה״כ" "₪398"
  kv "מספר מעקב" "IL-99283-X" copy="IL-99283-X"` },
  { id: 'choices', lang: 'he', title: 'בחירה', src: `title "איזו מסעדה להזמין להערב?" sub="שלוש שמתאימות ל־4 סועדים ב־20:00"
options
  option "טאיזו" "אסייתי · 12 דק׳ הליכה" value="₪₪₪" icon=food badge="מומלץ" say="תזמין שולחן בטאיזו ל־4 ב־20:00"
  option "הבסטה" "ים־תיכוני · 5 דק׳ הליכה" value="₪₪" icon=food say="תזמין שולחן בהבסטה ל־4 ב־20:00"
  option "פורט סעיד" "ישראלי · 9 דק׳ הליכה" value="₪₪" icon=food say="תזמין שולחן בפורט סעיד ל־4 ב־20:00"
choices ["מוקדם יותר","מאוחר יותר","משהו זול יותר"] say="חפש לי מסעדה: {}"` },
  { id: 'form', lang: 'he', title: 'טופס', src: `form "הזמנת מונית" submit="הזמן" say="תזמין מונית מ{from} ל{to} בשעה {time}, {people} נוסעים, {type}. {notes}"
  input from "מאיפה" value="הבית" required
  input to "לאן" placeholder="כתובת יעד" required
  input time "שעה" type=time value="18:30"
  stepper people "נוסעים" value=2 min=1 max=6
  select type "סוג" ["רגילה","גדולה","נגישה"] value="רגילה"
  toggle notes "כיסא תינוק" onvalue="עם כיסא תינוק" offvalue=""` },
  { id: 'event', lang: 'he', title: 'יומן ומשימות', src: `card "מחר, יום חמישי" icon=calendar
  event "ישיבת צוות שבועית" date=2026-12-04 time="09:30–10:15" place="חדר ישיבות 2" with="דנה, יואב +3"
  event "ארוחת צהריים עם נועה" date=2026-12-04 time="13:00" place="קפה לנדוור"
  divider
  checklist "לפני הישיבה"
    check "לשלוח את המצגת" done
    check "לעדכן את טבלת התקציב"
    check "להזמין כיבוד"
  task "דוח רבעוני לרואת החשבון" status="בתהליך" due="עד ה־10" who="אני"` },
  { id: 'product', lang: 'he', title: 'מוצרים', src: `title "מצאתי 3 שואבי אבק רובוטיים" sub="ממוינים לפי מחיר"
carousel
  product "Roborock S8" "שאיבה + שטיפה" price="₪2,190" was="₪2,690" off="-19%" rating=4.7 count=1240 badge="הכי משתלם"
    btn "פרטים" say="ספר לי עוד על Roborock S8"
  product "Dreame L20" "תחנת ריקון אוטומטית" price="₪2,850" rating=4.6 count=860
    btn "פרטים" say="ספר לי עוד על Dreame L20"
  product "iRobot j9+" "זיהוי מכשולים" price="₪3,400" rating=4.4 count=2110
    btn "פרטים" say="ספר לי עוד על iRobot j9+"` },
  { id: 'flight', lang: 'he', title: 'טיסה', src: `flight TLV FCO dep="06:40" arr="09:35" date="יום ה׳ 12.12" code="LY385" airline="אל על" dur="3:55 ש׳" stops="ישירה" status="בזמן" gate=B7 terminal=3 price="$182"
  buttons
    btn "הוסף ליומן" say="תוסיף את הטיסה ליומן"
    btn "צ׳ק־אין" open="https://www.elal.com"
countdown "עד ההמראה" secs=93784` },
  { id: 'misc', lang: 'he', title: 'מדדים נוספים', src: `card "בריאות השבוע" icon=pulse
  row
    ring 82 "צעדים" tone=ok
    ring 6.5 "שעות שינה" max=8 unit="ש׳"
    gauge 64 "דופק מנוחה" max=120 text="64"
  tracker ["ok","ok","warn","ok","ok","bad","ok","ok","ok","ok","warn","ok","ok","ok"] "אימונים ב־14 הימים האחרונים" value="11/14"
  segments [["שינה",7],["עבודה",9],["פנאי",5],["נסיעות",3]] "יום ממוצע (שעות)"
  barlist [["ריצה",42],["אופניים",31],["שחייה",12],["יוגה",8]] unit="ק״מ"
  rating 4.5 "איכות שינה" count=7` },
  { id: 'info', lang: 'he', title: 'טקסט ומידע', src: `card "מתכון: שקשוקה" sub="ל־4 מנות"
  recipe "שקשוקה קלאסית" time="25 דק׳" serves=4 level="קל" ingredients=["6 ביצים","800 גר׳ עגבניות מרוסקות","פלפל אדום","4 שיני שום","כמון ופפריקה"] steps=["לטגן פלפל ושום 5 דקות","להוסיף עגבניות ותבלינים, לבשל 10 דקות","לשבור ביצים ולכסות 6 דקות"]
fold "טיפים"
  | אפשר להוסיף **פטה** בסוף. מגישים עם לחם טרי.
  quote "הסוד הוא לא לערבב אחרי שהביצים בפנים." by="סבתא"
contact "נועה לוי" "רואת חשבון" phone="052-555-0142" email="noa@example.com"
place "קפה לנדוור" addr="דיזנגוף 142" rating=4.3 hours="פתוח עד 23:00" dist="450 מ׳"
stock "TEVA" "₪62.40" delta=+1.8% name="טבע" spark=[58,59,57,60,61,60,62]
sources [["ynet","https://www.ynet.co.il"],["כלכליסט","https://www.calcalist.co.il"]]` },

  { id: 'weather', lang: 'en', title: 'Weather', src: `weather "68°" rain place="Seattle" cond="Light rain" hi="71°" lo="58°" rain="80%" wind="9 mph" humidity="74%" hours=[["Now","68°","rain"],["2pm","70°","rain"],["5pm","69°","cloud"],["8pm","64°","cloud"],["11pm","60°","moon"]] days=[["Thu","71°","58°","rain"],["Fri","74°","59°","partly"],["Sat","79°","61°","sun"],["Sun","77°","60°","sun"]]` },
  { id: 'kpi', lang: 'en', title: 'KPIs', src: `card "November summary" sub="vs October" icon=chart
  stats 2
    stat "$18,420" "Revenue" delta=+12% spark=[12,14,13,17,16,19,22]
    stat "$7,310" "Spend" delta=+4% invert spark=[9,8,9,10,9,11,10]
    stat 86 "Orders" delta=-3
    stat "4.8" "Avg rating" icon=star tone=ok
  progress 72 "Quarterly goal"
  note "Marketing spend rose 18%. Worth checking the holiday campaign." tone=warn` },
  { id: 'charts', lang: 'en', title: 'Charts', src: `card "Sales by day"
  tabs
    tab "Bars"
      chart bar [["Mon",12],["Tue",18],["Wed",9],["Thu",22],["Fri",17],["Sat",6]] unit="$K"
    tab "Trend"
      chart area [["Jan",40,32],["Feb",48,35],["Mar",45,41],["Apr",60,44],["May",72,50],["Jun",68,58]] series=["This year","Last year"]
    tab "Split"
      chart donut [["Web",52],["Store",28],["Phone",14],["Other",6]] label="channels"` },
  { id: 'compare', lang: 'en', title: 'Comparison', src: `card "Laptop comparison" icon=search
  compare ["", "Air 13", "Pro 14", "XPS 13"] [["Price","$1,099","$1,999","$1,299"],["Weight","2.7 lb","3.4 lb","2.6 lb"],["Battery","18 h","22 h","14 h"],["OLED",false,true,true],["Fits you",["Yes","ok"],["Pricey","warn"],["Yes","ok"]]] best=1
  proscons pros=["Light and silent","All-day battery","Best price"] cons=["Two ports only","60Hz display"]
  buttons
    btn "Order the Air 13" say="Order the Air 13 for me" primary
    btn "More options" say="Show me more laptops under $1,300"` },
  { id: 'steps', lang: 'en', title: 'Steps and lists', src: `card "Order #4821" sub="Home delivery" badge="On the way" tone=info
  steps current=3
    step "Order received" "Sun, 9:12 am"
    step "Packed" "Sun, 2:40 pm"
    step "Out for delivery" "Today, 8:05 am"
    step "Delivered"
  list
    item "Wireless earbuds" "Black · qty 1" value="$89" icon=music
    item "Charging cable" "6 ft" value="$12" icon=bolt
  kv "Total" "$101"
  kv "Tracking" "US-99283-X" copy="US-99283-X"` },
  { id: 'choices', lang: 'en', title: 'Choices', src: `title "Which restaurant for tonight?" sub="Three that fit 4 people at 8 pm"
options
  option "Taizu" "Asian · 12 min walk" value="$$$" icon=food badge="Top pick" say="Book Taizu for 4 at 8 pm"
  option "Habasta" "Mediterranean · 5 min walk" value="$$" icon=food say="Book Habasta for 4 at 8 pm"
  option "Port Said" "Israeli · 9 min walk" value="$$" icon=food say="Book Port Said for 4 at 8 pm"
choices ["Earlier","Later","Something cheaper"] say="Find me a restaurant: {}"` },
  { id: 'form', lang: 'en', title: 'Form', src: `form "Book a ride" submit="Book" say="Book a ride from {from} to {to} at {time} for {people} people, {type}. {notes}"
  input from "From" value="Home" required
  input to "To" placeholder="Destination" required
  input time "Time" type=time value="18:30"
  stepper people "Passengers" value=2 min=1 max=6
  select type "Car" ["Standard","XL","Accessible"] value="Standard"
  toggle notes "Child seat" onvalue="with a child seat" offvalue=""
  slider tip "Tip" min=0 max=30 value=15 unit="%"` },
  { id: 'event', lang: 'en', title: 'Calendar and tasks', src: `card "Tomorrow, Thursday" icon=calendar
  event "Weekly team sync" date=2026-12-04 time="9:30–10:15" place="Room 2" with="Dana, Yoav +3"
  event "Lunch with Noa" date=2026-12-04 time="1:00 pm" place="Cafe Landwer"
  divider
  checklist "Before the meeting"
    check "Send the deck" done
    check "Update the budget sheet"
    check "Order snacks"
  task "Quarterly report for the accountant" status="In progress" due="by the 10th" who="Me"` },
  { id: 'product', lang: 'en', title: 'Products', src: `title "3 robot vacuums I found" sub="Sorted by price"
carousel
  product "Roborock S8" "Vacuum + mop" price="$599" was="$749" off="-20%" rating=4.7 count=1240 badge="Best value"
    btn "Details" say="Tell me more about the Roborock S8"
  product "Dreame L20" "Self-emptying dock" price="$799" rating=4.6 count=860
    btn "Details" say="Tell me more about the Dreame L20"
  product "iRobot j9+" "Obstacle detection" price="$899" rating=4.4 count=2110
    btn "Details" say="Tell me more about the iRobot j9+"` },
  { id: 'flight', lang: 'en', title: 'Flight', src: `flight SFO JFK dep="6:40 am" arr="3:15 pm" date="Thu, Dec 12" code="UA 512" airline="United" dur="5h 35m" stops="Nonstop" status="Delayed 20m" gate=B7 terminal=3 price="$182"
  buttons
    btn "Add to calendar" say="Add this flight to my calendar"
    btn "Check in" open="https://www.united.com"
countdown "Until takeoff" secs=93784` },
  { id: 'misc', lang: 'en', title: 'More metrics', src: `card "Health this week" icon=pulse
  row
    ring 82 "Steps goal" tone=ok
    ring 6.5 "Sleep" max=8 unit="h"
    gauge 64 "Resting HR" max=120 text="64"
  tracker ["ok","ok","warn","ok","ok","bad","ok","ok","ok","ok","warn","ok","ok","ok"] "Workouts, last 14 days" value="11/14"
  segments [["Sleep",7],["Work",9],["Leisure",5],["Commute",3]] "Average day (hours)"
  barlist [["Running",42],["Cycling",31],["Swimming",12],["Yoga",8]] unit="km"
  rating 4.5 "Sleep quality" count=7` },
  { id: 'info', lang: 'en', title: 'Text and info', src: `card "Recipe" sub="Serves 4"
  recipe "Classic shakshuka" time="25 min" serves=4 level="Easy" ingredients=["6 eggs","28 oz crushed tomatoes","1 red pepper","4 garlic cloves","Cumin and paprika"] steps=["Fry pepper and garlic for 5 minutes","Add tomatoes and spices, simmer 10 minutes","Crack in the eggs and cover for 6 minutes"]
fold "Tips"
  | Add **feta** at the end. Serve with fresh bread.
  quote "The secret is not to stir once the eggs are in." by="Grandma"
contact "Noa Levy" "Accountant" phone="+1 555 0142" email="noa@example.com"
place "Cafe Landwer" addr="142 Dizengoff St" rating=4.3 hours="Open until 11 pm" dist="0.3 mi"
stock "AAPL" "$229.40" delta=-0.8% name="Apple Inc." spark=[232,231,233,230,229,230,229]
code "curl -s https://api.example.com/v1/status | jq .ok"
sources [["Reuters","https://www.reuters.com"],["The Verge","https://www.theverge.com"]]` },
  { id: 'data', lang: 'en', title: 'Bound to widget data', data: { city: 'Haifa', temp: 21, rows: [{ n: 'Milk', q: 2, done: true }, { n: 'Bread', q: 1 }, { n: 'Coffee', q: 1 }], week: [3, 5, 4, 7, 6, 8, 9] }, src: `card "Shopping · {city}" icon=cart
  stat $temp "Outside now" unit="°C" spark=$week
  list
    each $rows
      item "{.n}" value=$.q icon=tag
  table ["Item","Qty"] [["Milk",2],["Bread",1],["Coffee",1],["Eggs",12]]
  btn "Refresh" say="Refresh my shopping widget" icon=refresh` },
];
