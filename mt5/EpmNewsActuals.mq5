//+------------------------------------------------------------------+
//| EpmNewsActuals.mq5                                               |
//| Expert Advisor: watches the MT5 economic calendar and sends the  |
//| real (actual) number of every release to the site as soon as MT5 |
//| has it, usually within seconds. The News page shows it and the   |
//| engine can compare it with the forecast.                         |
//| It does NOT trade.                                               |
//+------------------------------------------------------------------+
#property copyright "Executive Prime Markets"
#property version   "1.00"
#property strict

input string SiteUrl       = "https://executiveprimemarkets.site"; // your site (no slash at the end). Add it in Tools > Options > Expert Advisors > Allow WebRequest
input string SignalsKey    = "";                                   // the same key your cron jobs use (SIGNALS_SECRET). Type it here yourself
input string Currencies    = "USD,EUR,GBP,JPY,AUD,NZD,CAD,CHF";    // currencies to watch
input bool   HighImpactOnly = false;                               // false = also medium impact (jobless claims and similar)
input int    PollSeconds   = 5;                                    // how often to look at the calendar
input int    HoursBack     = 3;                                    // only releases of the last hours are sent

ulong  g_sent[];          // calendar value ids already delivered
string g_lastWhy = "";

bool WasSent(ulong id)
{
   for(int i = 0; i < ArraySize(g_sent); i++) if(g_sent[i] == id) return true;
   return false;
}

void MarkSent(ulong id)
{
   int n = ArraySize(g_sent);
   if(n > 2000) { ArrayRemove(g_sent, 0, 1000); n = ArraySize(g_sent); }
   ArrayResize(g_sent, n + 1);
   g_sent[n] = id;
}

//--- text safe for JSON
string J(string s)
{
   StringReplace(s, "\\", "/");
   StringReplace(s, "\"", "'");
   StringReplace(s, "\r", " ");
   StringReplace(s, "\n", " ");
   return s;
}

//--- a calendar number the way the site shows it: 0.3%  150K  4.6%
string Fmt(double v, const MqlCalendarEvent &ev)
{
   string s = DoubleToString(v, (int)ev.digits);
   if(ev.unit == CALENDAR_UNIT_PERCENT) s += "%";
   switch(ev.multiplier)
   {
      case CALENDAR_MULTIPLIER_THOUSANDS:  s += "K"; break;
      case CALENDAR_MULTIPLIER_MILLIONS:   s += "M"; break;
      case CALENDAR_MULTIPLIER_BILLIONS:   s += "B"; break;
      case CALENDAR_MULTIPLIER_TRILLIONS:  s += "T"; break;
   }
   return s;
}

int OnInit()
{
   if(SignalsKey == "") Print("EpmNewsActuals: type your SignalsKey in the inputs, otherwise the site refuses the numbers.");
   EventSetTimer(MathMax(2, PollSeconds));
   Poll();
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason)
{
   EventKillTimer();
}

void OnTimer()
{
   Poll();
}

void Poll()
{
   if(SignalsKey == "") return;
   datetime nowSrv = TimeTradeServer();
   long off = (long)(TimeGMT() - nowSrv);
   off = (off >= 0 ? (off + 450) / 900 : (off - 450) / 900) * 900;       // server time -> GMT, in whole quarter hours

   string cur[];
   StringSplit(Currencies, ',', cur);
   string items = "";
   ulong ids[];
   int count = 0;

   for(int c = 0; c < ArraySize(cur); c++)
   {
      string code = cur[c];
      StringTrimLeft(code); StringTrimRight(code);
      MqlCalendarValue vals[];
      int total = CalendarValueHistory(vals, nowSrv - HoursBack * 3600, nowSrv + 60, NULL, code);
      for(int k = 0; k < total; k++)
      {
         if(!vals[k].HasActualValue() || WasSent(vals[k].id)) continue;
         MqlCalendarEvent ev;
         if(!CalendarEventById(vals[k].event_id, ev)) continue;
         if(ev.type != CALENDAR_TYPE_INDICATOR) continue;
         if(ev.importance != CALENDAR_IMPORTANCE_HIGH && (HighImpactOnly || ev.importance != CALENDAR_IMPORTANCE_MODERATE)) continue;

         string f = vals[k].HasForecastValue() ? Fmt(vals[k].GetForecastValue(), ev) : "";
         string p = vals[k].HasPreviousValue() ? Fmt(vals[k].GetPreviousValue(), ev) : "";
         string item = StringFormat("{\"t\":%I64d,\"c\":\"%s\",\"n\":\"%s\",\"a\":\"%s\",\"f\":\"%s\",\"p\":\"%s\"}",
                                    (long)vals[k].time + off, code, J(ev.name), Fmt(vals[k].GetActualValue(), ev), f, p);
         if(items != "") items += ",";
         items += item;
         ArrayResize(ids, count + 1);
         ids[count++] = vals[k].id;
      }
   }
   if(count == 0) return;

   string body = "{\"items\":[" + items + "]}";
   char post[], res[];
   string rh;
   int n = StringToCharArray(body, post, 0, WHOLE_ARRAY, CP_UTF8);
   ArrayResize(post, n - 1);                                              // without the closing zero
   ResetLastError();
   int http = WebRequest("POST", SiteUrl + "/api/news", "Content-Type: application/json\r\nAuthorization: Bearer " + SignalsKey + "\r\n", 6000, post, res, rh);
   if(http != 200)
   {
      string why = "the site answered " + IntegerToString(http) + " (MT5 error " + IntegerToString(GetLastError()) + ")";
      if(why != g_lastWhy) Print("EpmNewsActuals: numbers not sent: ", why, ". Check SiteUrl, SignalsKey and Allow WebRequest. Will try again.");
      g_lastWhy = why;
      return;
   }
   if(g_lastWhy != "") Print("EpmNewsActuals: sending works again.");
   g_lastWhy = "";
   for(int i = 0; i < count; i++) MarkSent(ids[i]);
   PrintFormat("EpmNewsActuals: sent %d release(s) to the site.", count);
}
