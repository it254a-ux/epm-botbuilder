//+------------------------------------------------------------------+
//| EpmNewsHistory.mq5                                               |
//| Script: collects the history of high-impact news (previous,      |
//| forecast, actual) from the MT5 economic calendar and measures    |
//| how each pair moved 5 / 15 / 60 minutes after every release.     |
//| Result: Common\Files\EpmNewsHistory.csv                          |
//| The site's own analysis engine learns from this file.            |
//+------------------------------------------------------------------+
#property copyright "Executive Prime Markets"
#property version   "1.00"
#property script_show_inputs

input int    YearsBack = 2;                                                        // how many years of news to collect
input string Currencies = "USD,EUR,GBP,JPY,AUD,NZD,CAD,CHF";                       // currencies to collect
input string Symbols = "EURUSD,GBPUSD,USDJPY,USDCHF,USDCAD,AUDUSD,NZDUSD,XAUUSD"; // your MT5 symbol names (check them in Market Watch)
input bool   HighImpactOnly = false;                                               // false = also medium impact (needed for early hints such as jobless claims)

//--- price at (or just before) a time, from M1 candles
bool PriceAt(string sym, datetime t, double &price)
{
   MqlRates r[];
   int n = CopyRates(sym, PERIOD_M1, t - 60, 1, r);   // the candle that closed just before t... (start time t-60, 1 candle)
   if(n < 1) return false;
   price = r[0].close;
   return price > 0;
}

//--- percent change from the minute before the release to "minutes" after it
string Move(string sym, datetime t, int minutes, double base)
{
   double p;
   if(base <= 0 || !PriceAt(sym, t + minutes * 60, p)) return "";
   return DoubleToString((p - base) / base * 100.0, 4);
}

string Clean(string s)
{
   StringReplace(s, ",", ";");
   StringReplace(s, "\"", "'");
   return s;
}

void OnStart()
{
   string cur[], sym[];
   StringSplit(Currencies, ',', cur);
   StringSplit(Symbols, ',', sym);
   for(int i = 0; i < ArraySize(sym); i++) SymbolSelect(sym[i], true);

   int h = FileOpen("EpmNewsHistory.csv", FILE_WRITE | FILE_TXT | FILE_ANSI | FILE_COMMON);
   if(h == INVALID_HANDLE) { Print("Cannot open EpmNewsHistory.csv, error ", GetLastError()); return; }
   FileWriteString(h, "time_server,currency,event,importance,previous,forecast,actual,surprise,symbol,pct_5m,pct_15m,pct_60m\r\n");

   datetime to = TimeTradeServer();
   datetime from = to - (datetime)(YearsBack * 365 * 86400);
   int events = 0, rows = 0;

   for(int c = 0; c < ArraySize(cur); c++)
   {
      string code = cur[c];
      StringTrimLeft(code); StringTrimRight(code);
      MqlCalendarValue vals[];
      int total = CalendarValueHistory(vals, from, to, NULL, code);
      PrintFormat("%s: %d calendar values", code, total);
      for(int k = 0; k < total; k++)
      {
         MqlCalendarEvent ev;
         if(!CalendarEventById(vals[k].event_id, ev)) continue;
         if(ev.type != CALENDAR_TYPE_INDICATOR) continue;                      // numbers only (no speeches or holidays)
         if(ev.importance != CALENDAR_IMPORTANCE_HIGH && (HighImpactOnly || ev.importance != CALENDAR_IMPORTANCE_MODERATE)) continue;
         if(!vals[k].HasActualValue() || !vals[k].HasForecastValue()) continue; // need both to measure a surprise

         double actual = vals[k].GetActualValue();
         double forecast = vals[k].GetForecastValue();
         double previous = vals[k].HasPreviousValue() ? vals[k].GetPreviousValue() : 0;
         int surprise = actual > forecast ? 1 : (actual < forecast ? -1 : 0);
         datetime t = vals[k].time;
         events++;

         for(int s = 0; s < ArraySize(sym); s++)
         {
            string sy = sym[s];
            StringTrimLeft(sy); StringTrimRight(sy);
            if(StringFind(sy, code) < 0) continue;                              // only pairs that contain this currency
            double base;
            if(!PriceAt(sy, t, base)) continue;                                  // no candles for that time
            string line = StringFormat("%s,%s,%s,%d,%s,%s,%s,%d,%s,%s,%s,%s\r\n",
               TimeToString(t, TIME_DATE | TIME_MINUTES), code, Clean(ev.name), (int)ev.importance,
               DoubleToString(previous, 4), DoubleToString(forecast, 4), DoubleToString(actual, 4), surprise, sy,
               Move(sy, t, 5, base), Move(sy, t, 15, base), Move(sy, t, 60, base));
            FileWriteString(h, line);
            rows++;
         }
      }
   }
   FileClose(h);
   PrintFormat("EpmNewsHistory: %d releases measured, %d rows written to Common\\Files\\EpmNewsHistory.csv", events, rows);
   Alert("EpmNewsHistory finished: ", rows, " rows. File: Common\\Files\\EpmNewsHistory.csv");
}
