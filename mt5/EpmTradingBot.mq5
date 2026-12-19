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
input double Lots           = 0.1;                                  // trade size
input double StopPercent    = 1.0;                                  // first stop, % of price against you (site uses 1.0)
input int    MaxAgeSeconds  = 180;                                  // ignore signals older than this
input int    MaxOpen        = 1;                                    // most trades open at once
input int    PollSeconds    = 5;                                    // how often to ask the site
input string LadderLevels   = "0.35,0.5,0.7,0.9,1.1";               // used if the site does not send them
input double FixedTargetPercent = 0;                                // the site's method: take profit at this % move and stop at StopPercent, nothing else. 0 = use the profit ladder instead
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
      if(GetNum(obj, "ageSeconds") > MaxAgeSeconds) { GlobalVariableSet(SeenKey(id), 1); continue; }
      OpenSignal(id, GetStr(obj, "name"), GetStr(obj, "side"));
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
         if(age > 86400) { GlobalVariableDel(nm); GlobalVariableDel(SeenKey(nm)); }   // tidy up old ones
         continue;
      }
      if(age > MaxAgeSeconds) { GlobalVariableSet(SeenKey(nm), 1); continue; }
      string p[];
      if(StringSplit(nm, '|', p) < 3) continue;
      string sym = p[1];
      double lots = Lots;
      bool listed = false;
      for(int k = 0; k < ArraySize(g_symbols); k++) if(g_symbols[k] == sym) { lots = g_lots[k]; listed = true; }
      if(!listed) { GlobalVariableSet(SeenKey(nm), 1); continue; }   // only the markets in MarketMap are traded
      string ifKey = "EPMIF|" + p[1] + "|" + p[2], itKey = "EPMIT|" + p[1] + "|" + p[2];
      g_pendLevel = GlobalVariableCheck(ifKey) ? GlobalVariableGet(ifKey) : 0;
      g_pendTf    = GlobalVariableCheck(itKey) ? (int)GlobalVariableGet(itKey) : 300;
      OpenSymbol(nm, sym, lots, buy ? "BUY" : "SELL");
      g_pendLevel = 0;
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
   LoadMap();
   LoadLevels(LadderLevels);
   trade.SetExpertMagicNumber(MagicNumber);
   trade.SetDeviationInPoints(100);
   trade.SetTypeFilling(ORDER_FILLING_FOK);
   EventSetTimer(1);
   Print("EPM robot started. Markets: ", MarketMap);
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason) { EventKillTimer(); }

void OnTimer()
{
   static datetime last = 0;
   ManageLadder();
   ManageIdea();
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
