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
      if(GetStr(obj, "status") != "open") { GlobalVariableSet(SeenKey(id), 1); continue; }
      if(GetNum(obj, "ageSeconds") > MaxAgeSeconds) { GlobalVariableSet(SeenKey(id), 1); continue; }
      int k = MarketIndex(GetStr(obj, "name"));
      if(k < 0) { GlobalVariableSet(SeenKey(id), 1); continue; }   // not a market in MarketMap
      if(OpenSymbol(id, g_symbols[k], g_lots[k], GetStr(obj, "side")) && DrawSetups) DrawPlan(g_symbols[k], obj);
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
   Print("EPM client bot started. Markets: ", MarketMap);
   Show("Starting...");
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason) { EventKillTimer(); Comment(""); }

void OnTimer()
{
   ManageLadder();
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
