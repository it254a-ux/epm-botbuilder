//+------------------------------------------------------------------+
//| EpmTradingBot.mq5  -  Executive Prime Markets signal robot        |
//| Reads new signals from your site, opens the trade on MT5 and moves |
//| the stop up the profit ladder (lock exactly at the level reached). |
//+------------------------------------------------------------------+
#property copyright "Executive Prime Markets"
#property version   "1.00"
#property strict

#include <Trade\Trade.mqh>

input string Source        = "smartmoney";                         // where signals come from: smartmoney (the EpmSmartMoneySignals robot), site, or both
input string SiteUrl        = "https://executiveprimemarkets.site"; // your site (no slash at the end)
input string SignalsKey     = "";                                   // the same key your cron jobs use
input string MarketMap      = "US 500=US SP 500;US Tech 100;Wall Street 30;Europe 50;Germany 40;Netherlands 25;France 40;US Small Cap 2000;US Mid Cap 400;Australia 200;China H Shares;BTCUSD=BTCUSD=0.01;ETHUSD=ETHUSD=0.01";                 // Name, Name=Symbol or Name=Symbol=Lots, separate with ; (MT5 allows only 255 characters here)
input string MoreMarkets    = "Japan 225;Hong Kong 50;XAUUSD=XAUUSD=0.01;GBPUSD=GBPUSD=0.01;USDCHF=USDCHF=0.01;NZDUSD=NZDUSD=0.01";   // more markets, same format as MarketMap (MT5 allows only 255 characters in one box). Gold and forex use 0.01 lots
input double Lots           = 0.1;                                  // trade size
input double StopPercent    = 1.0;                                  // first stop, % of price against you (site uses 1.0)
input int    MaxAgeSeconds  = 180;                                  // ignore signals older than this
input int    MaxOpen        = 35;                                   // most trades open at once
input int    PollSeconds    = 5;                                    // how often to ask the site
input string LadderLevels   = "0.35,0.5,0.7,0.9,1.1";               // used if the site does not send them
input double FixedTargetPercent = 0;                                // the site's method: take profit at this % move and stop at StopPercent, nothing else. 0 = use the profit ladder instead
input bool   OnePerMarket   = true;                                // true = only one trade per market at a time. false = trade EVERY signal, even when that market already has a trade open
input long   MagicNumber    = 2540001;
input bool   CloseWhenIdeaFails = false;                             // close the trade when a candle CLOSES beyond the signal's "idea fails" level (a wick does not count). false = only the stops

CTrade   trade;
double   g_levels[];
string   g_names[];
string   g_symbols[];
double   g_lots[];
double   g_pendLevel = 0;   // the "idea fails" level of the signal being opened (0 = unknown)
int      g_pendTf    = 300; // candle length (seconds) of the chart that found the signal

//--- helpers ---------------------------------------------------------
string Trim(string s) { StringTrimLeft(s); StringTrimRight(s); return s; }

void LoadLevels(string csv)
{
   string parts[];
   int n = StringSplit(csv, ',', parts);
   ArrayResize(g_levels, 0);
   for(int i = 0; i < n; i++)
   {
      double v = StringToDouble(Trim(parts[i]));
      if(v > 0) { int k = ArraySize(g_levels); ArrayResize(g_levels, k + 1); g_levels[k] = v; }
   }
   ArraySort(g_levels);
}

void LoadMap()
{
   string pairs[];
   string all = MarketMap + ((StringLen(MoreMarkets) > 0) ? ";" + MoreMarkets : "");
   int n = StringSplit(all, ';', pairs);
   ArrayResize(g_names, 0);
   ArrayResize(g_symbols, 0);
   ArrayResize(g_lots, 0);
   for(int i = 0; i < n; i++)
   {
      string kv[];
      int parts = StringSplit(pairs[i], '=', kv);
      if(parts < 1 || parts > 3) continue;            // Name, Name=Symbol or Name=Symbol=Lots (a single word is both the name and the symbol)
      int k = ArraySize(g_names);
      ArrayResize(g_names, k + 1);
      ArrayResize(g_symbols, k + 1);
      ArrayResize(g_lots, k + 1);
      g_names[k]   = Trim(kv[0]);
      g_symbols[k] = Trim(kv[parts == 1 ? 0 : 1]);
      g_lots[k]    = (parts == 3) ? StringToDouble(Trim(kv[2])) : Lots;
      if(g_lots[k] <= 0) g_lots[k] = Lots;
   }
}

string SymbolFor(string name)
{
   for(int i = 0; i < ArraySize(g_names); i++) if(g_names[i] == name) return g_symbols[i];
   return "";
}

double LotsFor(string name)
{
   for(int i = 0; i < ArraySize(g_names); i++) if(g_names[i] == name) return g_lots[i];
   return Lots;
}

string GetStr(string obj, string key)
{
   string pat = "\"" + key + "\":\"";
   int p = StringFind(obj, pat);
   if(p < 0) return "";
   p += StringLen(pat);
   int q = StringFind(obj, "\"", p);
   if(q < 0) return "";
   return StringSubstr(obj, p, q - p);
}

double GetNum(string obj, string key)
{
   string pat = "\"" + key + "\":";
   int p = StringFind(obj, pat);
   if(p < 0) return 0;
   p += StringLen(pat);
   int e = p;
   int len = StringLen(obj);
   while(e < len)
   {
      ushort c = StringGetCharacter(obj, e);
      if(c == ',' || c == '}' || c == ']') break;
      e++;
   }
   return StringToDouble(StringSubstr(obj, p, e - p));
}

// remember a signal id for good (survives restarts)
string SeenKey(string id)
{
   ulong h = 5381;
   for(int i = 0; i < StringLen(id); i++) h = h * 33 + (ulong)StringGetCharacter(id, i);
   return "epm_" + (string)h;
}

int OurPositions()
{
   int c = 0;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong t = PositionGetTicket(i);
      if(t == 0) continue;
      if(PositionGetInteger(POSITION_MAGIC) == MagicNumber) c++;
   }
   return c;
}

// is this bot already in a trade on this market? (one trade per market at a time)
bool OurPositionOn(string sym)
{
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong t = PositionGetTicket(i);
      if(t == 0) continue;
      if(PositionGetInteger(POSITION_MAGIC) == MagicNumber && PositionGetString(POSITION_SYMBOL) == sym) return true;
   }
   // a trade this bot opened a moment ago may not show in the list yet
   string lk = "EPMLAST|" + sym;
   if(GlobalVariableCheck(lk) && (long)TimeCurrent() - (long)GlobalVariableGet(lk) < 15) return true;
   return false;
}

//--- ask the site ----------------------------------------------------
string Fetch()
{
   string url = SiteUrl + "/api/auto-trade?action=mt5&minutes=10&key=" + SignalsKey;
   char post[], result[];
   string headers = "", resHeaders;
   ResetLastError();
   int code = WebRequest("GET", url, headers, 5000, post, result, resHeaders);
   if(code == -1)
   {
      Print("WebRequest failed (", GetLastError(), "). Add ", SiteUrl, " under Tools > Options > Expert Advisors > Allow WebRequest.");
      return "";
   }
   if(code != 200) { Print("Site answered ", code); return ""; }
   return CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
}

void OpenSymbol(string id, string sym, double lots, string side);
void OpenSignal(string id, string name, string side)
{
   string sym = SymbolFor(name);
   if(sym == "") return;                                   // not a market we trade
   OpenSymbol(id, sym, LotsFor(name), side);
}

void OpenSymbol(string id, string sym, double lots, string side)
{
   double ideaLevel = g_pendLevel; int ideaTf = g_pendTf;
   g_pendLevel = 0;
   if(!SymbolSelect(sym, true)) { Print("Symbol not found on this account: ", sym); GlobalVariableSet(SeenKey(id), 1); return; }
   if(OnePerMarket && OurPositionOn(sym)) { Print(sym, ": already in a trade, the new signal is skipped (one trade per market)."); GlobalVariableSet(SeenKey(id), 1); return; }
   if(OurPositions() >= MaxOpen) return;
   // netting account: only one position per market, a second signal would merge into it or close it, so skip it
   if(AccountInfoInteger(ACCOUNT_MARGIN_MODE) != ACCOUNT_MARGIN_MODE_RETAIL_HEDGING && PositionSelect(sym))
   { Print("Netting account: already in a ", sym, " trade, new signal skipped."); GlobalVariableSet(SeenKey(id), 1); return; }

   double step = SymbolInfoDouble(sym, SYMBOL_VOLUME_STEP);
   double vol  = MathFloor(lots / step + 1e-9) * step;
   vol = MathMax(vol, SymbolInfoDouble(sym, SYMBOL_VOLUME_MIN));
   int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);

   bool ok;
   if(side == "BUY")
   {
      double px = SymbolInfoDouble(sym, SYMBOL_ASK);
      double sl = NormalizeDouble(px * (1.0 - StopPercent / 100.0), digits);
      double tpB = FixedTargetPercent > 0 ? NormalizeDouble(px * (1.0 + FixedTargetPercent / 100.0), digits) : 0;
      ok = trade.Buy(vol, sym, 0, sl, tpB, "EPM");
   }
   else
   {
      double px = SymbolInfoDouble(sym, SYMBOL_BID);
      double sl = NormalizeDouble(px * (1.0 + StopPercent / 100.0), digits);
      double tpS = FixedTargetPercent > 0 ? NormalizeDouble(px * (1.0 - FixedTargetPercent / 100.0), digits) : 0;
      ok = trade.Sell(vol, sym, 0, sl, tpS, "EPM");
   }
   if(ok)
   {
      GlobalVariableSet(SeenKey(id), 1);
      GlobalVariableSet("EPMLAST|" + sym, (double)TimeCurrent());
      Print("Opened ", side, " ", sym, " for signal ", id);
      if(ideaLevel > 0)
      {
         // remember the level for this position (the position id is the key)
         long pid = 0;
         ulong dl = trade.ResultDeal();
         if(dl > 0 && HistoryDealSelect(dl)) pid = HistoryDealGetInteger(dl, DEAL_POSITION_ID);
         if(pid == 0) pid = (long)trade.ResultOrder();
         if(pid > 0)
         {
            GlobalVariableSet("EPMIF|" + (string)pid, ideaLevel);
            GlobalVariableSet("EPMIT|" + (string)pid, (double)ideaTf);
         }
      }
   }
   else   Print("Could not open ", side, " ", sym, ": ", trade.ResultRetcodeDescription());
}

//--- SCORE: every signal this bot receives is followed, traded or not ----------
// win = the ladder made a profit, loss = the stop was hit (same rule as the signal robot's SCORE). Results are kept in EpmBotScore.csv
struct Trk { string id; string name; string sym; bool buy; double entry; long start; long scanned; double maxFav; double lockPct; bool traded; };
Trk  g_trk[];
bool g_scoreOpen = false;
datetime g_lastTrack = 0, g_lastScore = 0;

string TrackKey(string id) { return SeenKey(id) + "t"; }

double LevelFor(double movePct)
{
   double level = 0;
   for(int k = 0; k < ArraySize(g_levels); k++) if(movePct >= g_levels[k] - 1e-9) level = g_levels[k];
   int nl = ArraySize(g_levels);
   if(nl >= 2 && movePct >= g_levels[nl - 1] - 1e-9)
   {
      double stepSz = g_levels[nl - 1] - g_levels[nl - 2];
      if(stepSz > 0) level = g_levels[nl - 1] + MathFloor((movePct - g_levels[nl - 1]) / stepSz + 1e-9) * stepSz;
   }
   return level;
}

void PendingSave()
{
   string f = "EpmBotPending.txt";
   if(ArraySize(g_trk) == 0) { if(FileIsExist(f, FILE_COMMON)) FileDelete(f, FILE_COMMON); return; }
   int h = FileOpen(f, FILE_WRITE | FILE_TXT | FILE_ANSI | FILE_COMMON);
   if(h == INVALID_HANDLE) return;
   for(int i = 0; i < ArraySize(g_trk); i++)
      FileWriteString(h, g_trk[i].id + "|" + g_trk[i].name + "|" + g_trk[i].sym + "|" + (g_trk[i].buy ? "1" : "0") + "|" + DoubleToString(g_trk[i].entry, 8) + "|" +
                         IntegerToString(g_trk[i].start) + "|" + IntegerToString(g_trk[i].scanned) + "|" + DoubleToString(g_trk[i].maxFav, 8) + "|" +
                         DoubleToString(g_trk[i].lockPct, 8) + "|" + (g_trk[i].traded ? "1" : "0") + "\r\n");
   FileClose(h);
}

void PendingLoad()
{
   string f = "EpmBotPending.txt";
   if(!FileIsExist(f, FILE_COMMON)) return;
   int h = FileOpen(f, FILE_READ | FILE_TXT | FILE_ANSI | FILE_COMMON | FILE_SHARE_READ);
   if(h == INVALID_HANDLE) return;
   while(!FileIsEnding(h))
   {
      string line = FileReadString(h);
      string p[];
      if(StringSplit(line, '|', p) < 10) continue;
      int k = ArraySize(g_trk);
      ArrayResize(g_trk, k + 1);
      g_trk[k].id = p[0]; g_trk[k].name = p[1]; g_trk[k].sym = p[2]; g_trk[k].buy = (p[3] == "1");
      g_trk[k].entry = StringToDouble(p[4]); g_trk[k].start = StringToInteger(p[5]); g_trk[k].scanned = StringToInteger(p[6]);
      g_trk[k].maxFav = StringToDouble(p[7]); g_trk[k].lockPct = StringToDouble(p[8]); g_trk[k].traded = (p[9] == "1");
      SymbolSelect(g_trk[k].sym, true);
   }
   FileClose(h);
   if(ArraySize(g_trk) > 0) Print("Score: ", ArraySize(g_trk), " signal(s) still being followed were restored after the restart.");
}

// start following a signal; returns its place in g_trk (-1 = not followed)
int TrackAdd(string id, string name, string sym, bool buy, double entry, long startServer)
{
   if(entry <= 0) return -1;
   if(GlobalVariableCheck(TrackKey(id)))
   {
      for(int i = 0; i < ArraySize(g_trk); i++) if(g_trk[i].id == id) return i;
      return -1;                                                  // already followed and finished
   }
   GlobalVariableSet(TrackKey(id), 1);
   int k = ArraySize(g_trk);
   ArrayResize(g_trk, k + 1);
   g_trk[k].id = id; g_trk[k].name = name; g_trk[k].sym = sym; g_trk[k].buy = buy; g_trk[k].entry = entry;
   g_trk[k].start = startServer; g_trk[k].scanned = startServer - 60; g_trk[k].maxFav = 0; g_trk[k].lockPct = 0; g_trk[k].traded = false;
   SymbolSelect(sym, true);
   return k;
}

void ScoreWrite(int i, long closedServer)
{
   long off = (long)MathRound(((double)TimeGMT() - (double)TimeCurrent()) / 900.0) * 900;   // server time to GMT
   int digits = (int)SymbolInfoInteger(g_trk[i].sym, SYMBOL_DIGITS);
   int h = FileOpen("EpmBotScore.csv", FILE_READ | FILE_WRITE | FILE_CSV | FILE_ANSI | FILE_COMMON | FILE_SHARE_READ | FILE_SHARE_WRITE, ',');
   if(h == INVALID_HANDLE) return;
   if(FileSize(h) == 0) FileWrite(h, "signal_gmt", "market", "side", "entry", "result_percent", "traded", "settled_gmt");
   FileSeek(h, 0, SEEK_END);
   double res = g_trk[i].lockPct > 0 ? g_trk[i].lockPct : -StopPercent;
   FileWrite(h, TimeToString((datetime)(g_trk[i].start + off), TIME_DATE | TIME_MINUTES), g_trk[i].name, g_trk[i].buy ? "BUY" : "SELL",
             DoubleToString(g_trk[i].entry, digits), DoubleToString(res, 2), g_trk[i].traded ? "YES" : "NO", TimeToString((datetime)(closedServer + off), TIME_DATE | TIME_MINUTES));
   FileClose(h);
}

void TrackUpdate()
{
   bool dirty = false;
   for(int i = ArraySize(g_trk) - 1; i >= 0; i--)
   {
      double wasLock = g_trk[i].lockPct, wasFav = g_trk[i].maxFav;
      bool done = false;
      MqlRates rt[];
      int n = CopyRates(g_trk[i].sym, PERIOD_M1, (datetime)(g_trk[i].scanned + 60), TimeCurrent(), rt);
      for(int b = 0; b < n && !done; b++)
      {
         if((long)rt[b].time < g_trk[i].start - 59) continue;
         g_trk[i].scanned = (long)rt[b].time;
         double e = g_trk[i].entry;
         double fav = g_trk[i].buy ? (rt[b].high - e) / e * 100.0 : (e - rt[b].low) / e * 100.0;
         double adv = g_trk[i].buy ? (e - rt[b].low) / e * 100.0 : (rt[b].high - e) / e * 100.0;
         double curStop = g_trk[i].lockPct > 0 ? g_trk[i].lockPct : -StopPercent;
         if(-adv <= curStop + 1e-9) { ScoreWrite(i, (long)rt[b].time); done = true; break; }
         if(fav > g_trk[i].maxFav) g_trk[i].maxFav = fav;
         g_trk[i].lockPct = LevelFor(g_trk[i].maxFav);
      }
      bool old = ((long)TimeCurrent() - g_trk[i].start) > 2 * 86400;
      if(done || old)
      {
         for(int k = i; k < ArraySize(g_trk) - 1; k++) g_trk[k] = g_trk[k + 1];
         ArrayResize(g_trk, ArraySize(g_trk) - 1);
         dirty = true;
      }
      else if(wasLock != g_trk[i].lockPct || wasFav != g_trk[i].maxFav) dirty = true;
   }
   if(dirty) PendingSave();
}

//--- the SCORE button and panel ---------------------------------------
void MakeScoreButton()
{
   string b = "EPMTS_BTN";
   if(ObjectFind(0, b) >= 0) return;
   if(!ObjectCreate(0, b, OBJ_BUTTON, 0, 0, 0)) return;
   ObjectSetString(0, b, OBJPROP_TEXT, "SCORE");
   ObjectSetInteger(0, b, OBJPROP_CORNER, CORNER_LEFT_UPPER);
   ObjectSetInteger(0, b, OBJPROP_XDISTANCE, 8);
   ObjectSetInteger(0, b, OBJPROP_YDISTANCE, 35);
   ObjectSetInteger(0, b, OBJPROP_XSIZE, 56);
   ObjectSetInteger(0, b, OBJPROP_YSIZE, 20);
   ObjectSetInteger(0, b, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, b, OBJPROP_HIDDEN, true);
}

void StyleScoreButton()
{
   string b = "EPMTS_BTN";
   ObjectSetString(0, b, OBJPROP_FONT, "Segoe UI Semilight");
   ObjectSetInteger(0, b, OBJPROP_FONTSIZE, 8);
   ObjectSetInteger(0, b, OBJPROP_COLOR, g_scoreOpen ? C'15,23,42' : C'200,208,222');
   ObjectSetInteger(0, b, OBJPROP_BGCOLOR, g_scoreOpen ? C'125,211,252' : C'17,21,31');
   ObjectSetInteger(0, b, OBJPROP_BORDER_COLOR, g_scoreOpen ? C'125,211,252' : C'52,60,78');
}

string ScPad(string t, int n) { while(StringLen(t) < n) t += " "; return t; }

void ScLine(int idx, string text, color c, int y0)
{
   string nm = "EPMTS_L" + IntegerToString(idx);
   if(ObjectFind(0, nm) < 0)
   {
      ObjectCreate(0, nm, OBJ_LABEL, 0, 0, 0);
      ObjectSetInteger(0, nm, OBJPROP_CORNER, CORNER_LEFT_UPPER);
      ObjectSetInteger(0, nm, OBJPROP_XDISTANCE, 16);
      ObjectSetString(0, nm, OBJPROP_FONT, "Consolas");
      ObjectSetInteger(0, nm, OBJPROP_FONTSIZE, 8);
      ObjectSetInteger(0, nm, OBJPROP_SELECTABLE, false);
      ObjectSetInteger(0, nm, OBJPROP_HIDDEN, true);
   }
   ObjectSetInteger(0, nm, OBJPROP_YDISTANCE, y0 + idx * 14);
   ObjectSetInteger(0, nm, OBJPROP_COLOR, c);
   ObjectSetString(0, nm, OBJPROP_TEXT, text);
}

string ScRow(string label, int n, int w, int l, double net)
{
   double rate = (w + l) > 0 ? 100.0 * w / (w + l) : 0;
   return ScPad(label, 14) + StringFormat("%3d sig  %3d W  %3d L  %4.0f%%  %+.2f%%", n, w, l, rate, net);
}

void BuildScore()
{
   ObjectsDeleteAll(0, "EPMTS_L");
   ObjectDelete(0, "EPMTS_BG");
   ObjectDelete(0, "EPMTS_AC");
   if(!g_scoreOpen) { ChartRedraw(0); return; }
   long gmt = (long)TimeGMT();
   long day0 = gmt - gmt % 86400;
   MqlDateTime dt; TimeToStruct((datetime)gmt, dt);
   long week0 = day0 - (long)((dt.day_of_week + 6) % 7) * 86400;
   // [0] today  [1] this week  [2] all time   (all signals)   and  [3] traded this week  [4] not traded this week
   int n[5], w[5], l[5]; double net[5];
   ArrayInitialize(n, 0); ArrayInitialize(w, 0); ArrayInitialize(l, 0); ArrayInitialize(net, 0.0);
   string mk[]; int mn[], mw[], ml[]; double mnet[];
   int total = 0;
   int h = FileOpen("EpmBotScore.csv", FILE_READ | FILE_CSV | FILE_ANSI | FILE_COMMON | FILE_SHARE_READ | FILE_SHARE_WRITE, ',');
   if(h != INVALID_HANDLE)
   {
      bool first = true;
      while(!FileIsEnding(h))
      {
         string f[]; int nf = 0;
         while(!FileIsEnding(h))
         {
            string v = FileReadString(h);
            ArrayResize(f, nf + 1); f[nf++] = v;
            if(FileIsLineEnding(h)) break;
         }
         if(first) { first = false; continue; }
         if(nf < 6) continue;
         double r = StringToDouble(f[4]);
         long t = (long)StringToTime(f[0]);
         bool win = r > 0;
         bool traded = (f[5] == "YES");
         total++;
         for(int p = 0; p < 3; p++)
         {
            long from = p == 0 ? day0 : (p == 1 ? week0 : 0);
            if(t < from) continue;
            n[p]++; net[p] += r;
            if(win) w[p]++; else l[p]++;
         }
         if(t >= week0)
         {
            int q = traded ? 3 : 4;
            n[q]++; net[q] += r;
            if(win) w[q]++; else l[q]++;
            int k = -1;
            for(int j = 0; j < ArraySize(mk); j++) if(mk[j] == f[1]) { k = j; break; }
            if(k < 0)
            {
               k = ArraySize(mk);
               ArrayResize(mk, k + 1); ArrayResize(mn, k + 1); ArrayResize(mw, k + 1); ArrayResize(ml, k + 1); ArrayResize(mnet, k + 1);
               mk[k] = f[1]; mn[k] = 0; mw[k] = 0; ml[k] = 0; mnet[k] = 0;
            }
            mn[k]++; mnet[k] += r;
            if(win) mw[k]++; else ml[k]++;
         }
      }
      FileClose(h);
   }
   int rows = 8 + ArraySize(mk) + (ArraySize(mk) > 0 ? 1 : 0);
   int y0 = 86;
   string bg = "EPMTS_BG";
   ObjectCreate(0, bg, OBJ_RECTANGLE_LABEL, 0, 0, 0);
   ObjectSetInteger(0, bg, OBJPROP_CORNER, CORNER_LEFT_UPPER);
   ObjectSetInteger(0, bg, OBJPROP_XDISTANCE, 8);
   ObjectSetInteger(0, bg, OBJPROP_YDISTANCE, y0 - 11);
   ObjectSetInteger(0, bg, OBJPROP_XSIZE, 560);
   ObjectSetInteger(0, bg, OBJPROP_YSIZE, 16 + rows * 14);
   ObjectSetInteger(0, bg, OBJPROP_BGCOLOR, C'17,21,31');
   ObjectSetInteger(0, bg, OBJPROP_BORDER_COLOR, C'52,60,78');
   ObjectSetInteger(0, bg, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, bg, OBJPROP_HIDDEN, true);
   string ac = "EPMTS_AC";
   ObjectCreate(0, ac, OBJ_RECTANGLE_LABEL, 0, 0, 0);
   ObjectSetInteger(0, ac, OBJPROP_CORNER, CORNER_LEFT_UPPER);
   ObjectSetInteger(0, ac, OBJPROP_XDISTANCE, 8);
   ObjectSetInteger(0, ac, OBJPROP_YDISTANCE, y0 - 11);
   ObjectSetInteger(0, ac, OBJPROP_XSIZE, 560);
   ObjectSetInteger(0, ac, OBJPROP_YSIZE, 2);
   ObjectSetInteger(0, ac, OBJPROP_BGCOLOR, net[1] >= 0 ? C'74,222,128' : C'248,113,113');
   ObjectSetInteger(0, ac, OBJPROP_BORDER_COLOR, net[1] >= 0 ? C'74,222,128' : C'248,113,113');
   ObjectSetInteger(0, ac, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, ac, OBJPROP_HIDDEN, true);
   color cw = C'226,232,240', cg = C'110,231,160', cr = C'252,140,140', cm = C'125,211,252';
   int i = 0;
   ScLine(i++, "SIGNAL SCORE  all signals this bot got  win = profit, loss = stopped", cm, y0);
   ScLine(i++, ScRow("Today", n[0], w[0], l[0], net[0]), net[0] >= 0 ? cg : cr, y0);
   ScLine(i++, ScRow("This week", n[1], w[1], l[1], net[1]), net[1] >= 0 ? cg : cr, y0);
   ScLine(i++, ScRow("All time", n[2], w[2], l[2], net[2]), net[2] >= 0 ? cg : cr, y0);
   ScLine(i++, "This week:  traded by this bot / not traded", cm, y0);
   ScLine(i++, ScRow("  Traded", n[3], w[3], l[3], net[3]), net[3] >= 0 ? cg : cr, y0);
   ScLine(i++, ScRow("  Not traded", n[4], w[4], l[4], net[4]), net[4] >= 0 ? cg : cr, y0);
   ScLine(i++, "Still running: " + IntegerToString(ArraySize(g_trk)) + "   net = % of price" + (total == 0 ? "   (no finished signals yet)" : ""), cm, y0);
   if(ArraySize(mk) > 0)
   {
      ScLine(i++, "This week by market:", cm, y0);
      for(int j = 0; j < ArraySize(mk); j++)
         ScLine(i++, ScRow(mk[j], mn[j], mw[j], ml[j], mnet[j]), mnet[j] >= 0 ? cg : cr, y0);
   }
   ChartRedraw(0);
}

// entry price of a handed-over signal: the price now if the signal is fresh, else the open of the minute it came
double EntryNow(string sym, long created, bool buy)
{
   if((long)TimeCurrent() - created <= 30)
   {
      double a = SymbolInfoDouble(sym, SYMBOL_ASK), b = SymbolInfoDouble(sym, SYMBOL_BID);
      if(a > 0 && b > 0) return (a + b) / 2.0;
   }
   MqlRates r[];
   if(CopyRates(sym, PERIOD_M1, (datetime)created, 1, r) == 1) return r[0].open;
   return 0;
}

void ReadSignals()
{
   string body = Fetch();
   if(body == "") return;

   int lv = StringFind(body, "\"levels\":[");
   if(lv >= 0)
   {
      int s = lv + 10, e = StringFind(body, "]", s);
      if(e > s) LoadLevels(StringSubstr(body, s, e - s));
   }

   int sg = StringFind(body, "\"signals\":[");
   if(sg < 0) return;
   string rest = StringSubstr(body, sg);
   int p = 0;
   while(true)
   {
      int a = StringFind(rest, "{\"id\"", p);
      if(a < 0) break;
      int b = StringFind(rest, "}", a);
      if(b < 0) break;
      string obj = StringSubstr(rest, a, b - a + 1);
      p = b + 1;

      string id = GetStr(obj, "id");
      if(id == "" || GlobalVariableCheck(SeenKey(id))) continue;
      if(GetStr(obj, "status") != "open") { GlobalVariableSet(SeenKey(id), 1); continue; }
      int ti = -1;
      string tsym = SymbolFor(GetStr(obj, "name"));
      if(tsym != "")
      {
         int before = ArraySize(g_trk);
         ti = TrackAdd(id, GetStr(obj, "name"), tsym, GetStr(obj, "side") == "BUY", GetNum(obj, "entry"), (long)TimeCurrent() - (long)GetNum(obj, "ageSeconds"));
         if(ArraySize(g_trk) != before) PendingSave();
      }
      if(GetNum(obj, "ageSeconds") > MaxAgeSeconds) { GlobalVariableSet(SeenKey(id), 1); continue; }
      int open0 = OurPositions();
      OpenSignal(id, GetStr(obj, "name"), GetStr(obj, "side"));
      if(ti >= 0 && ti < ArraySize(g_trk) && OurPositions() > open0) { g_trk[ti].traded = true; PendingSave(); }
   }
}

//--- the ladder: lock exactly at the level reached ------------------
void ManageLadder()
{
   if(FixedTargetPercent > 0) return;      // the site's method: fixed target and stop, the ladder is not used
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong t = PositionGetTicket(i);
      if(t == 0 || PositionGetInteger(POSITION_MAGIC) != MagicNumber) continue;

      string sym   = PositionGetString(POSITION_SYMBOL);
      bool   buy   = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY;
      double open  = PositionGetDouble(POSITION_PRICE_OPEN);
      double sl    = PositionGetDouble(POSITION_SL);
      double tp    = PositionGetDouble(POSITION_TP);
      double cur   = buy ? SymbolInfoDouble(sym, SYMBOL_BID) : SymbolInfoDouble(sym, SYMBOL_ASK);
      int    digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);

      double movePct = (buy ? (cur - open) : (open - cur)) / open * 100.0;   // in favour of the trade

      double level = 0;
      for(int k = 0; k < ArraySize(g_levels); k++) if(movePct >= g_levels[k] - 1e-9) level = g_levels[k];
      // endless ladder: past the last step, keep adding steps of the same size (the gap between the last two steps)
      int nl = ArraySize(g_levels);
      if(nl >= 2 && movePct >= g_levels[nl - 1] - 1e-9)
      {
         double stepSz = g_levels[nl - 1] - g_levels[nl - 2];
         if(stepSz > 0) level = g_levels[nl - 1] + MathFloor((movePct - g_levels[nl - 1]) / stepSz + 1e-9) * stepSz;
      }
      if(level <= 0) continue;

      double newSl = NormalizeDouble(buy ? open * (1.0 + level / 100.0) : open * (1.0 - level / 100.0), digits);
      bool better = (sl == 0) || (buy ? newSl > sl : newSl < sl);
      if(!better) continue;
      // the broker keeps stops a minimum distance from the price: if the step is too close, put the stop as close as allowed
      double pt  = SymbolInfoDouble(sym, SYMBOL_POINT);
      double gap = (double)MathMax(SymbolInfoInteger(sym, SYMBOL_TRADE_STOPS_LEVEL), SymbolInfoInteger(sym, SYMBOL_TRADE_FREEZE_LEVEL)) * pt + 2.0 * pt;
      if(buy && newSl > cur - gap) newSl = NormalizeDouble(cur - gap, digits);
      if(!buy && newSl < cur + gap) newSl = NormalizeDouble(cur + gap, digits);
      if(sl != 0 && (buy ? newSl <= sl : newSl >= sl)) continue;   // not better than the stop we already have
      if(!trade.PositionModify(t, newSl, tp)) Print("Could not move the stop: ", trade.ResultRetcodeDescription());
   }
}

//--- signals handed over by the EpmSmartMoneySignals robot (shared inside this MT5) ---
void ReadSmartMoney()
{
   for(int i = GlobalVariablesTotal() - 1; i >= 0; i--)
   {
      string nm = GlobalVariableName(i);
      if(StringFind(nm, "EPMSM|") != 0) continue;
      long v = (long)GlobalVariableGet(nm);
      long created = v / 2;
      bool buy = (v % 2) == 1;
      long age = (long)TimeCurrent() - created;
      if(GlobalVariableCheck(SeenKey(nm)))
      {
         if(age > 86400) { GlobalVariableDel(nm); GlobalVariableDel(SeenKey(nm)); GlobalVariableDel(TrackKey(nm)); }   // tidy up old ones
         continue;
      }
      string p[];
      if(StringSplit(nm, '|', p) < 3) continue;
      string sym = p[1];
      // follow every signal handed over, for the SCORE, whether it gets traded or not
      int ti = -1;
      {
         int before = ArraySize(g_trk);
         string tname = sym;
         for(int m = 0; m < ArraySize(g_symbols); m++) if(g_symbols[m] == sym) { tname = g_names[m]; break; }
         ti = TrackAdd(nm, tname, sym, buy, EntryNow(sym, created, buy), created);
         if(ArraySize(g_trk) != before) PendingSave();
      }
      if(age > MaxAgeSeconds) { GlobalVariableSet(SeenKey(nm), 1); continue; }
      double lots = Lots;
      bool listed = false;
      for(int k = 0; k < ArraySize(g_symbols); k++) if(g_symbols[k] == sym) { lots = g_lots[k]; listed = true; }
      if(!listed) { GlobalVariableSet(SeenKey(nm), 1); continue; }   // only the markets in MarketMap are traded
      string ifKey = "EPMIF|" + p[1] + "|" + p[2], itKey = "EPMIT|" + p[1] + "|" + p[2];
      g_pendLevel = GlobalVariableCheck(ifKey) ? GlobalVariableGet(ifKey) : 0;
      g_pendTf    = GlobalVariableCheck(itKey) ? (int)GlobalVariableGet(itKey) : 300;
      int open0 = OurPositions();
      OpenSymbol(nm, sym, lots, buy ? "BUY" : "SELL");
      g_pendLevel = 0;
      if(ti >= 0 && ti < ArraySize(g_trk) && OurPositions() > open0) { g_trk[ti].traded = true; PendingSave(); }
   }
}

//--- the idea fails: a candle closed beyond the signal's stop level (the video's break and hold). Close the trade now ---
void ManageIdea()
{
   if(!CloseWhenIdeaFails) return;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong t = PositionGetTicket(i);
      if(t == 0 || PositionGetInteger(POSITION_MAGIC) != MagicNumber) continue;
      long pid = PositionGetInteger(POSITION_IDENTIFIER);
      string ifKey = "EPMIF|" + (string)pid;
      if(!GlobalVariableCheck(ifKey)) continue;                 // no level known for this trade: only the stops apply
      double level = GlobalVariableGet(ifKey);
      int tfs = GlobalVariableCheck("EPMIT|" + (string)pid) ? (int)GlobalVariableGet("EPMIT|" + (string)pid) : 300;
      ENUM_TIMEFRAMES tf = tfs >= 900 ? PERIOD_M15 : PERIOD_M5;
      string sym = PositionGetString(POSITION_SYMBOL);
      bool buy = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY;
      long openT = PositionGetInteger(POSITION_TIME);
      MqlRates rt[];
      ArraySetAsSeries(rt, false);
      if(CopyRates(sym, tf, 1, 1, rt) < 1) continue;            // the last CLOSED candle
      if((long)rt[0].time + PeriodSeconds(tf) <= openT) continue;   // it closed before the trade opened: not about this trade
      bool failed = buy ? (rt[0].close < level) : (rt[0].close > level);
      if(!failed) continue;
      GlobalVariableSet("EPMIFC|" + (string)pid, 1);
      Print("Idea failed: a ", EnumToString(tf), " candle closed ", DoubleToString(rt[0].close, (int)SymbolInfoInteger(sym, SYMBOL_DIGITS)),
            " beyond ", DoubleToString(level, (int)SymbolInfoInteger(sym, SYMBOL_DIGITS)), ". Closing ", sym);
      if(!trade.PositionClose(t)) Print("Could not close: ", trade.ResultRetcodeDescription());
   }
}

//--- events ----------------------------------------------------------
int OnInit()
{
   if(Source != "smartmoney" && SignalsKey == "") { Print("Enter SignalsKey in the robot's inputs."); return INIT_PARAMETERS_INCORRECT; }
   // every time the bot is attached (or its inputs are changed) it asks you to confirm the number of open trades
   {
      string acct = (AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_REAL ? "REAL" : "DEMO") + " account " + (string)AccountInfoInteger(ACCOUNT_LOGIN);
      int ans = MessageBox("This bot will have up to " + IntegerToString(MaxOpen) + " trades open at the same time" + (OnePerMarket ? " (one trade per market)." : " (EVERY signal is traded, several trades on one market are allowed).") + "\n\n" + acct + "\nLots: " + DoubleToString(Lots, 2) + " per trade (a market in MarketMap can have its own lots)\n\nAre you OK with " + IntegerToString(MaxOpen) + " open trades?", "EPM Trading Bot", MB_YESNO | MB_ICONQUESTION);
      if(ans != IDYES) { Print("EPM robot: not started, you did not confirm ", MaxOpen, " open trades."); return INIT_FAILED; }
   }
   LoadMap();
   LoadLevels(LadderLevels);
   trade.SetExpertMagicNumber(MagicNumber);
   trade.SetDeviationInPoints(100);
   trade.SetTypeFilling(ORDER_FILLING_FOK);
   EventSetTimer(1);
   PendingLoad();
   MakeScoreButton();
   StyleScoreButton();
   Print("EPM robot started. Markets: ", MarketMap, ";", MoreMarkets);
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   PendingSave();
   ObjectsDeleteAll(0, "EPMTS_");
}

void OnChartEvent(const int id, const long &lparam, const double &dparam, const string &sparam)
{
   if(id == CHARTEVENT_OBJECT_CLICK && sparam == "EPMTS_BTN")
   {
      g_scoreOpen = !g_scoreOpen;
      ObjectSetInteger(0, "EPMTS_BTN", OBJPROP_STATE, false);
      StyleScoreButton();
      BuildScore();
   }
}

void OnTimer()
{
   static datetime last = 0;
   ManageLadder();
   ManageIdea();
   if(TimeLocal() - g_lastTrack >= 10) { g_lastTrack = TimeLocal(); TrackUpdate(); }
   if(g_scoreOpen && TimeLocal() - g_lastScore >= 30) { g_lastScore = TimeLocal(); BuildScore(); }
   if(Source != "smartmoney" && TimeLocal() - last >= PollSeconds) { last = TimeLocal(); ReadSignals(); }
   if(Source != "site") ReadSmartMoney();
}

void OnTick() { ManageLadder(); }

//--- the trade history file: MQL5\\Files in the common folder, EpmTrades.csv (opens in Excel) ---
void OnTradeTransaction(const MqlTradeTransaction &trans, const MqlTradeRequest &request, const MqlTradeResult &result)
{
   if(trans.type != TRADE_TRANSACTION_DEAL_ADD) return;
   ulong deal = trans.deal;
   if(deal == 0 || !HistoryDealSelect(deal)) return;
   if(HistoryDealGetInteger(deal, DEAL_MAGIC) != MagicNumber) return;
   if(HistoryDealGetInteger(deal, DEAL_ENTRY) != DEAL_ENTRY_OUT) return;

   string sym      = HistoryDealGetString(deal, DEAL_SYMBOL);
   long   closeT   = HistoryDealGetInteger(deal, DEAL_TIME);
   double closeP   = HistoryDealGetDouble(deal, DEAL_PRICE);
   double lots     = HistoryDealGetDouble(deal, DEAL_VOLUME);
   double profit   = HistoryDealGetDouble(deal, DEAL_PROFIT) + HistoryDealGetDouble(deal, DEAL_SWAP) + HistoryDealGetDouble(deal, DEAL_COMMISSION);
   long   reason   = HistoryDealGetInteger(deal, DEAL_REASON);
   bool   wasBuy   = HistoryDealGetInteger(deal, DEAL_TYPE) == DEAL_TYPE_SELL;     // a sell deal closes a buy
   long   posId    = HistoryDealGetInteger(deal, DEAL_POSITION_ID);
   long   openT = 0; double openP = 0;
   if(HistorySelectByPosition(posId))
      for(int i = 0; i < HistoryDealsTotal(); i++)
      {
         ulong d = HistoryDealGetTicket(i);
         if(HistoryDealGetInteger(d, DEAL_ENTRY) == DEAL_ENTRY_IN) { openT = HistoryDealGetInteger(d, DEAL_TIME); openP = HistoryDealGetDouble(d, DEAL_PRICE); break; }
      }
   long off = (long)MathRound(((double)TimeGMT() - (double)TimeCurrent()) / 900.0) * 900;   // server time to GMT
   string how = GlobalVariableCheck("EPMIFC|" + (string)posId) ? "idea failed (candle closed beyond the stop level)" : reason == DEAL_REASON_SL ? "stop (ladder or first stop)" : (reason == DEAL_REASON_TP ? "target" : "closed by hand or other");
   int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);

   int h = FileOpen("EpmTrades.csv", FILE_READ | FILE_WRITE | FILE_CSV | FILE_ANSI | FILE_COMMON | FILE_SHARE_READ | FILE_SHARE_WRITE, ',');
   if(h == INVALID_HANDLE) return;
   if(FileSize(h) == 0) FileWrite(h, "opened_gmt", "closed_gmt", "symbol", "side", "lots", "open_price", "close_price", "profit_money", "closed_by");
   FileSeek(h, 0, SEEK_END);
   FileWrite(h, TimeToString((datetime)(openT - off), TIME_DATE | TIME_MINUTES), TimeToString((datetime)(closeT - off), TIME_DATE | TIME_MINUTES), sym,
             wasBuy ? "BUY" : "SELL", DoubleToString(lots, 2), DoubleToString(openP, digits), DoubleToString(closeP, digits), DoubleToString(profit, 2), how);
   FileClose(h);
}
