//+------------------------------------------------------------------+
//| EpmClientBot.mq5  -  Executive Prime Markets client trading bot   |
//| Takes the signals found by the Executive Prime Markets signal      |
//| robot and trades them on THIS account (real or demo). One trade    |
//| per market at a time, a stop of StopPercent, and the profit ladder |
//| moves the stop up (lock exactly at the level reached).             |
//| It also draws each signal's plan on the market's chart: the entry   |
//| area, the break of structure, the entry, stop and target lines and  |
//| an arrow for where price is expected to go.                        |
//| It needs the access code you were given.                          |
//+------------------------------------------------------------------+
#property copyright "Executive Prime Markets"
#property version   "1.00"
#property strict

#include <Trade\Trade.mqh>

input string AccessCode     = "";                                   // the access code you were given (looks like EPM-XXXX-XXXX)
input string ServerUrl      = "https://executiveprimemarkets.site"; // where the signals come from (no slash at the end). Add it in Tools > Options > Expert Advisors > Allow WebRequest
input string MarketMap      = "US 500=US SP 500;US Tech 100;Wall Street 30;Europe 50;Germany 40;Netherlands 25;France 40;US Small Cap 2000;US Mid Cap 400;Australia 200;China H Shares;BTCUSD=BTCUSD=0.01;ETHUSD=ETHUSD=0.01"; // Name, Name=Symbol or Name=Symbol=Lots, separate with ;  The name is the market's name in the signal, the symbol is how YOUR broker calls it. A market that is not listed here is not traded (MT5 allows only 255 characters here)
input double Lots           = 0.1;                                  // trade size (a market with its own Lots in the map uses that)
input double StopPercent    = 1.0;                                  // first stop, % of price against you
input int    MaxAgeSeconds  = 180;                                  // ignore signals older than this
input int    MaxOpen        = 11;                                   // most trades open at once (always one trade per market)
input int    PollSeconds    = 5;                                    // how often to ask for new signals
input string LadderLevels   = "0.35,0.5,0.7,0.9,1.1";               // the profit ladder: the stop moves up to each level when price reaches it
input long   MagicNumber    = 2540002;                              // marks this bot's trades
input bool   DrawSetups     = true;                                 // draw each signal's plan on that market's chart (a chart is opened if the market has none)

CTrade   trade;
double   g_levels[];
string   g_names[];
string   g_symbols[];
double   g_lots[];
string   g_state = "";       // what the chart shows
datetime g_lastPoll = 0;
int      g_failStreak = 0;
bool     g_stopped = false;  // the access code is not valid (or has ended): ask only once a minute
datetime g_expAnnounced = 0;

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
   int n = StringSplit(MarketMap, ';', pairs);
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

int MarketIndex(string name)
{
   for(int i = 0; i < ArraySize(g_names); i++) if(g_names[i] == name) return i;
   return -1;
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
   return "epmc_" + (string)h;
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

bool OurPositionOn(string sym)
{
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong t = PositionGetTicket(i);
      if(t == 0) continue;
      if(PositionGetInteger(POSITION_MAGIC) == MagicNumber && PositionGetString(POSITION_SYMBOL) == sym) return true;
   }
   return false;
}

void Show(string s)
{
   if(s == g_state) return;
   g_state = s;
   Comment("EPM client bot\n" + s);
}

//--- ask for the signals ---------------------------------------------
string Fetch(int &code)
{
   char post[], result[];
   string resHeaders;
   ResetLastError();
   code = WebRequest("GET", ServerUrl + "/api/client-signals", "Authorization: Bearer " + AccessCode + "\r\n", 5000, post, result, resHeaders);
   if(code == -1)
   {
      Print("Could not reach the signal server (", GetLastError(), "). Add ", ServerUrl, " under Tools > Options > Expert Advisors > Allow WebRequest, and check your internet.");
      return "";
   }
   return CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
}

bool OpenSymbol(string id, string sym, double lots, string side)
{
   if(!SymbolSelect(sym, true)) { Print("Symbol not found on this account: ", sym, ". Fix it in MarketMap."); GlobalVariableSet(SeenKey(id), 1); return false; }
   if(OurPositionOn(sym)) { Print(sym, ": already in a trade, the new signal is skipped (one trade per market)."); GlobalVariableSet(SeenKey(id), 1); return false; }
   if(OurPositions() >= MaxOpen) return false;
   // netting account: only one position per market, a second signal would merge into it or close it, so skip it
   if(AccountInfoInteger(ACCOUNT_MARGIN_MODE) != ACCOUNT_MARGIN_MODE_RETAIL_HEDGING && PositionSelect(sym))
   { Print("Netting account: already in a ", sym, " trade, new signal skipped."); GlobalVariableSet(SeenKey(id), 1); return false; }

   double step = SymbolInfoDouble(sym, SYMBOL_VOLUME_STEP);
   double vol  = MathFloor(lots / step + 1e-9) * step;
   vol = MathMax(vol, SymbolInfoDouble(sym, SYMBOL_VOLUME_MIN));
   int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);

   bool ok;
   if(side == "BUY")
   {
      double px = SymbolInfoDouble(sym, SYMBOL_ASK);
      double sl = NormalizeDouble(px * (1.0 - StopPercent / 100.0), digits);
      ok = trade.Buy(vol, sym, 0, sl, 0, "EPM");
   }
   else
   {
      double px = SymbolInfoDouble(sym, SYMBOL_BID);
      double sl = NormalizeDouble(px * (1.0 + StopPercent / 100.0), digits);
      ok = trade.Sell(vol, sym, 0, sl, 0, "EPM");
   }
   if(ok) { GlobalVariableSet(SeenKey(id), 1); Print("Opened ", side, " ", sym, " (", DoubleToString(vol, 2), " lots) for signal ", id); }
   else   Print("Could not open ", side, " ", sym, ": ", trade.ResultRetcodeDescription());
   return ok;
}

//--- draw the signal's plan on the market's chart --------------------
long ServerFromGmt(long gmt)
{
   long off = (long)MathRound(((double)TimeGMT() - (double)TimeCurrent()) / 900.0) * 900;   // gmt = server + off
   return gmt - off;
}

long ChartOf(string sym, int tfSecs)
{
   for(long c = ChartFirst(); c >= 0; c = ChartNext(c))
      if(ChartSymbol(c) == sym) return c;
   return ChartOpen(sym, tfSecs >= 900 ? PERIOD_M15 : PERIOD_M5);   // 0 if it could not be opened
}

void PutLine(long cid, string name, long t1, double p1, long t2, double p2, color clr, ENUM_LINE_STYLE style, int width, bool arrow)
{
   ObjectCreate(cid, name, arrow ? OBJ_ARROWED_LINE : OBJ_TREND, 0, (datetime)t1, p1, (datetime)t2, p2);
   ObjectSetInteger(cid, name, OBJPROP_COLOR, clr);
   ObjectSetInteger(cid, name, OBJPROP_STYLE, style);
   ObjectSetInteger(cid, name, OBJPROP_WIDTH, width);
   ObjectSetInteger(cid, name, OBJPROP_RAY_RIGHT, false);
   ObjectSetInteger(cid, name, OBJPROP_SELECTABLE, false);
}

void PutText(long cid, string name, long t, double p, string txt, color clr, ENUM_ANCHOR_POINT anchor)
{
   ObjectCreate(cid, name, OBJ_TEXT, 0, (datetime)t, p);
   ObjectSetString(cid, name, OBJPROP_TEXT, txt);
   ObjectSetInteger(cid, name, OBJPROP_COLOR, clr);
   ObjectSetInteger(cid, name, OBJPROP_FONTSIZE, 9);
   ObjectSetInteger(cid, name, OBJPROP_ANCHOR, anchor);
   ObjectSetInteger(cid, name, OBJPROP_SELECTABLE, false);
}

void DrawPlan(string sym, string obj)
{
   bool buy = GetStr(obj, "side") == "BUY";
   int tfSecs = (int)GetNum(obj, "tf");
   long cid = ChartOf(sym, tfSecs);
   if(cid <= 0) return;
   string pre = "EPMC|" + sym + "|";
   ObjectsDeleteAll(cid, pre);                                 // only the newest plan is shown
   long now = (long)TimeCurrent();
   long sig = now - (long)GetNum(obj, "ageSeconds");           // when the signal came
   long end = now + 6 * 3600;                                  // lines run a little into the future
   double entry = GetNum(obj, "entry"), stop = GetNum(obj, "stop"), target = GetNum(obj, "target");
   double zTop = GetNum(obj, "zoneTop"), zBot = GetNum(obj, "zoneBottom"), bosLv = GetNum(obj, "bosLevel"), liq = GetNum(obj, "liq"), swp = GetNum(obj, "sweep");
   long zStart = (long)GetNum(obj, "zoneStart"), bosFrom = (long)GetNum(obj, "bosFrom"), bosTo = (long)GetNum(obj, "bosTo"), swpT = (long)GetNum(obj, "sweepTime");
   color zoneClr = buy ? C'20,70,45' : C'85,30,35';
   color sideClr = buy ? clrLimeGreen : clrTomato;

   if(zTop > 0 && zBot > 0)
   {
      long zt = zStart > 0 ? ServerFromGmt(zStart) : sig;
      string zn = pre + "zone";
      ObjectCreate(cid, zn, OBJ_RECTANGLE, 0, (datetime)zt, zTop, (datetime)end, zBot);
      ObjectSetInteger(cid, zn, OBJPROP_COLOR, zoneClr);
      ObjectSetInteger(cid, zn, OBJPROP_FILL, true);
      ObjectSetInteger(cid, zn, OBJPROP_BACK, true);
      ObjectSetInteger(cid, zn, OBJPROP_SELECTABLE, false);
      PutText(cid, pre + "zonetext", sig, zTop, (buy ? "BUY" : "SELL") + " ENTRY AREA", sideClr, ANCHOR_LEFT_LOWER);
   }
   if(bosLv > 0 && bosFrom > 0 && bosTo > 0)
   {
      long b1 = ServerFromGmt(bosFrom), b2 = ServerFromGmt(bosTo);
      PutLine(cid, pre + "bos", b1, bosLv, b2, bosLv, clrAqua, STYLE_SOLID, 1, false);
      PutText(cid, pre + "bostext", (b1 + b2) / 2, bosLv, "BOS", clrAqua, ANCHOR_LOWER);
   }
   if(swp > 0 && swpT > 0) PutText(cid, pre + "sweep", ServerFromGmt(swpT), swp, "SWEEP", clrOrange, buy ? ANCHOR_UPPER : ANCHOR_LOWER);
   if(liq > 0)
   {
      PutLine(cid, pre + "liq", sig, liq, end, liq, clrGold, STYLE_DASH, 1, false);
      PutText(cid, pre + "liqtext", end, liq, buy ? "BSL" : "SSL", clrGold, ANCHOR_RIGHT_LOWER);
   }
   if(entry > 0) { PutLine(cid, pre + "entry", sig, entry, end, entry, clrSilver, STYLE_SOLID, 1, false); PutText(cid, pre + "entrytext", end, entry, "ENTRY", clrSilver, ANCHOR_RIGHT_LOWER); }
   if(stop > 0)  { PutLine(cid, pre + "stop", sig, stop, end, stop, clrRed, STYLE_SOLID, 1, false); PutText(cid, pre + "stoptext", end, stop, "STOP", clrRed, ANCHOR_RIGHT_LOWER); }
   if(target > 0)
   {
      PutLine(cid, pre + "target", sig, target, end, target, clrLimeGreen, STYLE_SOLID, 1, false);
      PutText(cid, pre + "targettext", end, target, "TARGET", clrLimeGreen, ANCHOR_RIGHT_LOWER);
      if(entry > 0) PutLine(cid, pre + "move", sig, entry, sig + 12 * MathMax(tfSecs, 300), target, clrDodgerBlue, STYLE_SOLID, 2, true);   // where price is expected to go
   }
   ChartRedraw(cid);
}

//--- SCORE: every signal this bot receives is followed, traded or not ----------
// win = the ladder made a profit, loss = the stop was hit (same rule as the signal robot's SCORE). Results are kept in EpmClientScore.csv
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
   string f = "EpmClientPending.txt";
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
   string f = "EpmClientPending.txt";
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
   int h = FileOpen("EpmClientScore.csv", FILE_READ | FILE_WRITE | FILE_CSV | FILE_ANSI | FILE_COMMON | FILE_SHARE_READ | FILE_SHARE_WRITE, ',');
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
   string b = "EPMCS_BTN";
   if(ObjectFind(0, b) >= 0) return;
   if(!ObjectCreate(0, b, OBJ_BUTTON, 0, 0, 0)) return;
   ObjectSetString(0, b, OBJPROP_TEXT, "SCORE");
   ObjectSetInteger(0, b, OBJPROP_CORNER, CORNER_LEFT_UPPER);
   ObjectSetInteger(0, b, OBJPROP_XDISTANCE, 8);
   ObjectSetInteger(0, b, OBJPROP_YDISTANCE, 96);
   ObjectSetInteger(0, b, OBJPROP_XSIZE, 56);
   ObjectSetInteger(0, b, OBJPROP_YSIZE, 20);
   ObjectSetInteger(0, b, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, b, OBJPROP_HIDDEN, true);
}

void StyleScoreButton()
{
   string b = "EPMCS_BTN";
   ObjectSetString(0, b, OBJPROP_FONT, "Segoe UI Semilight");
   ObjectSetInteger(0, b, OBJPROP_FONTSIZE, 8);
   ObjectSetInteger(0, b, OBJPROP_COLOR, g_scoreOpen ? C'15,23,42' : C'200,208,222');
   ObjectSetInteger(0, b, OBJPROP_BGCOLOR, g_scoreOpen ? C'125,211,252' : C'17,21,31');
   ObjectSetInteger(0, b, OBJPROP_BORDER_COLOR, g_scoreOpen ? C'125,211,252' : C'52,60,78');
}

string ScPad(string t, int n) { while(StringLen(t) < n) t += " "; return t; }

void ScLine(int idx, string text, color c, int y0)
{
   string nm = "EPMCS_L" + IntegerToString(idx);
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
   ObjectsDeleteAll(0, "EPMCS_L");
   ObjectDelete(0, "EPMCS_BG");
   ObjectDelete(0, "EPMCS_AC");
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
   int h = FileOpen("EpmClientScore.csv", FILE_READ | FILE_CSV | FILE_ANSI | FILE_COMMON | FILE_SHARE_READ | FILE_SHARE_WRITE, ',');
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
   int y0 = 147;
   string bg = "EPMCS_BG";
   ObjectCreate(0, bg, OBJ_RECTANGLE_LABEL, 0, 0, 0);
   ObjectSetInteger(0, bg, OBJPROP_CORNER, CORNER_LEFT_UPPER);
   ObjectSetInteger(0, bg, OBJPROP_XDISTANCE, 8);
   ObjectSetInteger(0, bg, OBJPROP_YDISTANCE, y0 - 11);
   ObjectSetInteger(0, bg, OBJPROP_XSIZE, 520);
   ObjectSetInteger(0, bg, OBJPROP_YSIZE, 16 + rows * 14);
   ObjectSetInteger(0, bg, OBJPROP_BGCOLOR, C'17,21,31');
   ObjectSetInteger(0, bg, OBJPROP_BORDER_COLOR, C'52,60,78');
   ObjectSetInteger(0, bg, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, bg, OBJPROP_HIDDEN, true);
   string ac = "EPMCS_AC";
   ObjectCreate(0, ac, OBJ_RECTANGLE_LABEL, 0, 0, 0);
   ObjectSetInteger(0, ac, OBJPROP_CORNER, CORNER_LEFT_UPPER);
   ObjectSetInteger(0, ac, OBJPROP_XDISTANCE, 8);
   ObjectSetInteger(0, ac, OBJPROP_YDISTANCE, y0 - 11);
   ObjectSetInteger(0, ac, OBJPROP_XSIZE, 520);
   ObjectSetInteger(0, ac, OBJPROP_YSIZE, 2);
   ObjectSetInteger(0, ac, OBJPROP_BGCOLOR, net[1] >= 0 ? C'74,222,128' : C'248,113,113');
   ObjectSetInteger(0, ac, OBJPROP_BORDER_COLOR, net[1] >= 0 ? C'74,222,128' : C'248,113,113');
   ObjectSetInteger(0, ac, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, ac, OBJPROP_HIDDEN, true);
   color cw = C'226,232,240', cg = C'110,231,160', cr = C'252,140,140', cm = C'125,211,252';
   int i = 0;
   ScLine(i++, "SIGNAL SCORE  every signal received  win = ladder profit, loss = stopped", cm, y0);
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

void ReadSignals()
{
   int code = 0;
   string body = Fetch(code);
   if(code == -1) { g_failStreak++; Show("Cannot reach the signal server.\nAdd " + ServerUrl + " in Tools > Options > Expert Advisors > Allow WebRequest."); return; }
   if(code == 401)
   {
      string why = GetStr(body, "error");
      if(why == "") why = "access code refused";
      g_stopped = true;
      Show("Signals stopped: " + why + ".\nCheck AccessCode in the bot's inputs, or ask for a new one.");
      return;
   }
   if(code != 200) { g_failStreak++; Show("The signal server answered " + IntegerToString(code) + ". Trying again."); return; }
   g_failStreak = 0;
   g_stopped = false;

   double expSec = GetNum(body, "expires");
   string until = "";
   if(expSec > 0) until = " (access code valid until " + TimeToString((datetime)((long)expSec - ((long)TimeGMT() - (long)TimeLocal())), TIME_DATE | TIME_MINUTES) + " local time)";
   Show("Connected. Waiting for signals." + until + "\nOpen trades: " + IntegerToString(OurPositions()) + " of " + IntegerToString(MaxOpen));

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
      int k = MarketIndex(GetStr(obj, "name"));
      // follow every signal of a market in MarketMap for the SCORE, whether it gets traded or not
      int ti = -1;
      if(k >= 0 && GetStr(obj, "status") == "open")
      {
         int before = ArraySize(g_trk);
         ti = TrackAdd(id, GetStr(obj, "name"), g_symbols[k], GetStr(obj, "side") == "BUY", GetNum(obj, "entry"), (long)TimeCurrent() - (long)GetNum(obj, "ageSeconds"));
         if(ArraySize(g_trk) != before) PendingSave();
      }
      if(GetStr(obj, "status") != "open") { GlobalVariableSet(SeenKey(id), 1); continue; }
      if(GetNum(obj, "ageSeconds") > MaxAgeSeconds) { GlobalVariableSet(SeenKey(id), 1); continue; }
      if(k < 0) { GlobalVariableSet(SeenKey(id), 1); continue; }   // not a market in MarketMap
      if(OpenSymbol(id, g_symbols[k], g_lots[k], GetStr(obj, "side")))
      {
         if(ti >= 0 && ti < ArraySize(g_trk)) { g_trk[ti].traded = true; PendingSave(); }
         if(DrawSetups) DrawPlan(g_symbols[k], obj);
      }
   }
}

//--- the ladder: lock exactly at the level reached ------------------
void ManageLadder()
{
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

//--- events ----------------------------------------------------------
int OnInit()
{
   if(StringLen(Trim(AccessCode)) == 0) { Print("Enter your AccessCode in the bot's inputs."); Alert("EPM client bot: enter your AccessCode in the inputs."); return INIT_PARAMETERS_INCORRECT; }
   LoadMap();
   LoadLevels(LadderLevels);
   trade.SetExpertMagicNumber(MagicNumber);
   trade.SetDeviationInPoints(100);
   trade.SetTypeFilling(ORDER_FILLING_FOK);
   EventSetTimer(1);
   PendingLoad();
   MakeScoreButton();
   StyleScoreButton();
   Print("EPM client bot started. Markets: ", MarketMap);
   Show("Starting...");
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   PendingSave();
   ObjectsDeleteAll(0, "EPMCS_");
   Comment("");
}

void OnChartEvent(const int id, const long &lparam, const double &dparam, const string &sparam)
{
   if(id == CHARTEVENT_OBJECT_CLICK && sparam == "EPMCS_BTN")
   {
      g_scoreOpen = !g_scoreOpen;
      ObjectSetInteger(0, "EPMCS_BTN", OBJPROP_STATE, false);
      StyleScoreButton();
      BuildScore();
   }
}

void OnTimer()
{
   ManageLadder();
   if(TimeLocal() - g_lastTrack >= 10) { g_lastTrack = TimeLocal(); TrackUpdate(); }
   if(g_scoreOpen && TimeLocal() - g_lastScore >= 30) { g_lastScore = TimeLocal(); BuildScore(); }
   // normally every PollSeconds; a refused code or a failing connection is asked less often
   int wait = g_stopped ? 60 : (g_failStreak >= 3 ? 30 : PollSeconds);
   if(TimeLocal() - g_lastPoll >= wait) { g_lastPoll = TimeLocal(); ReadSignals(); }
}

void OnTick() { ManageLadder(); }

//--- the trade history file: MQL5\\Files in the common folder, EpmClientTrades.csv (opens in Excel) ---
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
   string how = reason == DEAL_REASON_SL ? "stop (ladder or first stop)" : (reason == DEAL_REASON_TP ? "target" : "closed by hand or other");
   int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);

   int h = FileOpen("EpmClientTrades.csv", FILE_READ | FILE_WRITE | FILE_CSV | FILE_ANSI | FILE_COMMON | FILE_SHARE_READ | FILE_SHARE_WRITE, ',');
   if(h == INVALID_HANDLE) return;
   if(FileSize(h) == 0) FileWrite(h, "opened_gmt", "closed_gmt", "symbol", "side", "lots", "open_price", "close_price", "profit_money", "closed_by");
   FileSeek(h, 0, SEEK_END);
   FileWrite(h, TimeToString((datetime)(openT - off), TIME_DATE | TIME_MINUTES), TimeToString((datetime)(closeT - off), TIME_DATE | TIME_MINUTES), sym,
             wasBuy ? "BUY" : "SELL", DoubleToString(lots, 2), DoubleToString(openP, digits), DoubleToString(closeP, digits), DoubleToString(profit, 2), how);
   FileClose(h);
}
