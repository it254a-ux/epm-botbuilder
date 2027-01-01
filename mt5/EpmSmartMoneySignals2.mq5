//+------------------------------------------------------------------+
//| EpmSmartMoneySignals2.mq5  -  Executive Prime Markets: Smart Money    |
//| Finds its own signals on MT5 candles (same rules as your site:     |
//| BOS + zone + sweep + MSS), draws them on the chart and, when you   |
//| switch TradeEnabled on, opens the trade the moment price touches   |
//| the entry and moves the stop up the profit ladder.                 |
//| Attach it to the chart of each market you want (any timeframe).    |
//+------------------------------------------------------------------+
#property copyright "Executive Prime Markets"
#property version   "1.00"
#property strict

#include <Trade\Trade.mqh>

input bool   SendToTradingBot = true;                           // when TradeEnabled is false: hand each signal to the EpmTradingBot, which opens the trade
input bool   TradeEnabled   = false;                                // false = only draw and log signals (Stage 1). true = open trades
input string MarketMap      = "Germany 40;France 40;Europe 50;UK 100;XAGUSD;XAUUSD;NZDUSD;GBPUSD;EURUSD;USDCHF;US Tech 100;BTCUSD=BTCUSD=0.01;ETHUSD=ETHUSD=0.01"; // signal name=MT5 symbol[=lots]
input string WatchOnlyMap   = "Wall Street 30;US 500=US SP 500;Netherlands 25;US Small Cap 2000;Australia 200;Japan 225;Hong Kong 50;Swiss 20;Spain 35;China H Shares;US Mid Cap 400"; // (MT5 allows only 255 characters here) markets that are only STUDIED: never sent, never traded. Their signals are followed quietly and written to EpmShadowResults.csv
input string WatchOnlyMap2  = "XRPUSD;SOLUSD;LTCUSD;DOGEUSD;USDJPY;AUDUSD;USDCAD;EURGBP;EURJPY;GBPJPY;AUDJPY;EURCHF;GBPCHF;CADJPY;NZDJPY;AUDNZD;EURAUD;GBPAUD;GBPCAD"; // more study-only markets (same as WatchOnlyMap: MT5 allows only 255 characters per input)
input bool   StudyMarkets   = false;                                // true = this chart also watches every market in WatchOnlyMap (study only). Turn it on in ONE extra copy of the robot, placed on a UK 100 chart (not on a market you trade)
input double Lots           = 0.1;                                  // trade size when the map has no size for this market
input double StopPercent    = 1.0;                                  // first stop, % of price against you (site uses 1.0)
input int    FreshSeconds   = 120;                                   // a touch of the entry older than this is too late
input string Sessions       = "7-21";                               // trade only between these GMT hours (0-24 = all day)
input bool   UseM5          = true;                                 // read the M5 chart
input bool   UseM15         = true;                                 // read the M15 chart
input bool   UseRealVolume = true;        // POC weighed by REAL volume: crypto from Binance, indices/gold/oil/forex from the CME futures (Yahoo); tick count only if a feed is down
input int    LabelSize     = 7;                                   // size of the names on the chart (smaller = thinner)
input bool   BoldText      = false;                               // true = bold names
input bool   ThinLines     = true;                                // true = every drawn line is 1 pixel thin
input bool   DrawOnChart    = true;                                 // draw zone, entry, stop and target
input bool   PopupAlert     = true;                                 // pop-up message when a signal appears
input bool   SoundOnSignal  = true;                                 // ring when a signal appears (a different sound for BUY and SELL), so you can take the trade by hand
input string SoundBuy      = "EpmRing.wav";                         // ringtone for a BUY. MT5 files: alert.wav, alert2.wav, news.wav, ok.wav, request.wav, wait.wav, timeout.wav. Your own .wav file goes in the MQL5\Sounds folder
input string SoundSell     = "EpmRing.wav";                        // ringtone for a SELL
input bool   RepeatRing    = true;                                 // keep ringing every few seconds until you press STOP, or the signal is no longer valid, or the time below is up
input int    RingEverySeconds = 20;                                 // seconds between rings
input int    RingMaxSeconds   = 120;                               // the ringing stops by itself after this many seconds
input double RingMaxRunRisk   = 3.0;                               // the ringing also stops when price is this many "stop distances" away from the entry (the entry has run away)
input bool   ShowLot       = true;                                 // write the lot to use on every signal (the most the competition allows)
input double LotForex      = 5;                                    // lot written on forex signals (FundedNext competition: max 5 per pair)
input double LotOther      = 3;                                    // lot written on all other signals (indices, gold, silver: max 3)
input string RulesLine     = "max 5 open at once - skip if 3 are already open - 2 stops today = stop for the day"; // reminder written on every signal
input bool   BigDayAlert   = true;                                 // special alert when several markets signal the SAME direction close together (a possible big day)
input int    BigDayMarkets = 4;                                    // how many different markets must agree
input int    BigDayMinutes = 60;                                   // ...within this many minutes
input bool   BigDayNeedMetalIndex = true;                          // and at least one metal (gold or silver) and one index must be among them
input string SoundBigDay   = "news.wav";                           // sound of the BIG DAY alert
input bool   PhonePush     = false;                                // also send the signal to your phone (MetaTrader app). Needs your MetaQuotes ID in Tools > Options > Notifications
input int    MaxOpen        = 10;                                   // most trades open at once
input string LadderLevels   = "0.35,0.5,0.7,0.9,1.1";               // profit steps in % of price
input long   MagicNumber    = 2540002;                              // keep different from EpmTradingBot (2540001)
input int    SlowLogMs      = 300;                                  // writes a line in the Experts tab when any part of the robot takes longer than this many milliseconds (0 = off). Only a log: nothing else changes
input bool   WatchAllMarkets = false;                                // true = one chart watches every market in MarketMap. false = only the chart it is on
input double LateTolerance  = 1.0;                                    // the age of a signal counts from its candle close. 0 = always trade it. Above 0 = skip it if price is already further than this fraction of the stop distance from the entry
input bool   Use4hFilter    = false;                                // true = the 4h chart must agree too (stricter, fewer signals). false = only the 1h chart decides, like the site
input bool   UseTopDown     = true;                                 // top-down: send a signal only when it agrees with who is in control on the 4h and 1h charts (buyers or sellers). false = send all
input double MaxSpreadShare  = 0;                                   // skip a signal when the broker's spread (buy price minus sell price) is more than this share of the distance from entry to target. 0 = off
input bool   Use15mCheck     = false;                                 // skip a signal that goes against who is in control on the 15m chart (the site does not have this check, false = same as the site)
input bool   UseWickCheck    = false;                                // skip a BUY right after a rejection wick from a high (or a SELL right after one from a low) on the same chart
input bool   UsePremDisc     = false;                                // BUY only in the lower half (discount) and SELL only in the upper half (premium) of the last 60 candles' range
input bool   UseDisplacement = false;                                // the setup needs a strong candle in its direction (big body, little wick) in the last 15 candles
input bool   UseBreakHold    = false;                                // the break of structure must hold: none of the 3 candles after it may close back over the broken level
input bool   UseZoneReject   = false;                                // the zone must reject price: skip if price closed through the zone, or the touching candle shows no rejection
input bool   UseRoomCheck    = false;                                // skip if the target is now closer than the stop, or price already ran half the way to the target
input bool   UseSiteMatch   = false;                                // send a signal only when the SITE has the same setup (the robot downloads the site's list of setups every few seconds). Needs SiteUrl and SignalsKey
input string SiteUrl        = "https://executiveprimemarkets.site"; // your site (no slash at the end). Add it in Tools > Options > Expert Advisors > Allow WebRequest
input string SignalsKey     = "";                                   // the same key your cron jobs use. Type it here yourself
input double SiteTolerancePct = 0.3;                                // the entry of the robot and of the site may differ by this % of price (broker prices differ a little from the site's)
input int    SiteSeconds    = 3;                                    // how often the site's list is downloaded
input bool   ClientFeed     = true;                                 // post every signal that is sent to your site's client mailbox, so the client trading bot (EpmClientBot) can trade it. Needs SiteUrl, SignalsKey and Allow WebRequest. Only signals that are really sent go there (never study-only or skipped ones)
input bool   UseNewsPause   = true;                                 // hold signals around high-impact news (MT5 economic calendar)
input bool   ShadowTrack    = true;                                 // skipped signals are NOT sent, but followed quietly and written to EpmShadowResults.csv (with the reason), so you can see later which checks were right
input bool   SendNewsActuals = true;                                 // also send the real number of every news release (CPI, jobs...) to the site, as soon as MT5 has it. Uses SiteUrl and SignalsKey. Does not trade
input string NewsCurrencies  = "USD,EUR,GBP,JPY,AUD,NZD,CAD,CHF";    // currencies watched for the news numbers
input bool   NewsHighOnly    = false;                                // false = also medium impact (jobless claims and similar)
input int    NewsPollSeconds = 5;                                    // how often the calendar is looked at
input int    NewsHoursBack   = 3;                                    // only releases of the last hours are sent
input int    NewsBeforeMin  = 120;                                  // minutes before the news
input int    NewsAfterMin   = 30;                                   // minutes after the news

#ifndef __MQL5__
#include <vector>
#endif

//==================== SMART MONEY ENGINE (same rules as the site: smc.ts, smc-control.ts) ====================
// Plain code only (no MT5 calls), so the same text can be tested against the site's engine.
class DVec
{
public:
#ifdef __MQL5__
   double a[];
#else
   std::vector<double> a;
#endif
   int n;
   DVec() { n = 0; }
   void Clear() { n = 0; }
   void Add(double v)
   {
#ifdef __MQL5__
      if(n >= ArraySize(a)) ArrayResize(a, n + 256);
      a[n] = v;
#else
      if(n >= (int)a.size()) a.resize(n + 256);
      a[n] = v;
#endif
      n++;
   }
};
class IVec
{
public:
#ifdef __MQL5__
   int a[];
#else
   std::vector<int> a;
#endif
   int n;
   IVec() { n = 0; }
   void Clear() { n = 0; }
   void Add(int v)
   {
#ifdef __MQL5__
      if(n >= ArraySize(a)) ArrayResize(a, n + 256);
      a[n] = v;
#else
      if(n >= (int)a.size()) a.resize(n + 256);
      a[n] = v;
#endif
      n++;
   }
};
class LVec
{
public:
#ifdef __MQL5__
   long a[];
#else
   std::vector<long> a;
#endif
   int n;
   LVec() { n = 0; }
   void Clear() { n = 0; }
   void Add(long v)
   {
#ifdef __MQL5__
      if(n >= ArraySize(a)) ArrayResize(a, n + 256);
      a[n] = v;
#else
      if(n >= (int)a.size()) a.resize(n + 256);
      a[n] = v;
#endif
      n++;
   }
};
// a list of candles, oldest first
class CandleList
{
public:
   LVec t;
   DVec o, h, l, c, v;   // v = volume of each candle (0 = none)
   int n;
   CandleList() { n = 0; }
   void Clear() { t.Clear(); o.Clear(); h.Clear(); l.Clear(); c.Clear(); v.Clear(); n = 0; }
   void Add(long tt, double oo, double hh, double ll, double cc, double vv = 0) { t.Add(tt); o.Add(oo); h.Add(hh); l.Add(ll); c.Add(cc); v.Add(vv); n++; }
};

const int    SMC_S           = 3;      // a swing point = highest / lowest of this many candles on each side
const int    SMC_BOS_MAX_AGE = 150;
const double SMC_MIN_LEG_ATR = 1.5;
const double SMC_MIN_ZONE_ATR = 0.3;
const double SMC_MAX_ZONE_ATR = 3.0;
const double SMC_SL_BUFFER_ATR = 0.1;
const double SMC_STRONG_BODY = 0.5;
#define SMC_MAX_SETUPS_N 6
#define SMC_EV_MAX 512
#ifdef __MQL5__
#define SMCARR SmcCore &out[]
#else
#define SMCARR SmcCore *out
#endif
const int    SMC_MAX_SETUPS  = 6;
const int    SMC_SHOW_FINISHED = 3;
const double SMC_LATE_SHARE  = 0.5;
const double SMC_MIN_RR      = 2.0;
const int    SMC_MAX_CANDLES = 400;
const int    SMC_MIN_CANDLES = 60;
const int    SMC_STALE_AFTER = 3;

// states
const int ST_NONE = 0;
const int ST_STALE = 1;
const int ST_WAIT_BOS = 2;
const int ST_WAIT_ZONE = 3;
const int ST_SWEEP = 4;
const int ST_READY = 5;
const int ST_INVALID = 6;
const int ST_EXPIRED = 7;
const int ST_POOR = 8;
const int ST_TARGET = 9;

void MirrorInto(CandleList &src, CandleList &dst)
{
   dst.Clear();
   for(int i = 0; i < src.n; i++)
      dst.Add(src.t.a[i], -src.o.a[i], -src.l.a[i], -src.h.a[i], -src.c.a[i], src.v.a[i]);
}

void PivotHighs(CandleList &c, int len, IVec &out)
{
   out.Clear();
   for(int i = SMC_S; i <= len - 1 - SMC_S; i++)
   {
      bool ok = true;
      for(int j = 1; j <= SMC_S && ok; j++)
         ok = (c.h.a[i - j] < c.h.a[i]) && (c.h.a[i + j] <= c.h.a[i]);
      if(ok) out.Add(i);
   }
}
void PivotLows(CandleList &c, int len, IVec &out)
{
   out.Clear();
   for(int i = SMC_S; i <= len - 1 - SMC_S; i++)
   {
      bool ok = true;
      for(int j = 1; j <= SMC_S && ok; j++)
         ok = (c.l.a[i - j] > c.l.a[i]) && (c.l.a[i + j] >= c.l.a[i]);
      if(ok) out.Add(i);
   }
}

// the normal candle size: average true range of the last 14 candles (0 when there are too few)
double AtrOf(CandleList &c, int len)
{
   if(len < 15) return 0;
   double sum = 0;
   for(int i = len - 14; i < len; i++)
   {
      double pc = c.c.a[i - 1];
      double tr = MathMax(c.h.a[i] - c.l.a[i], MathMax(MathAbs(c.h.a[i] - pc), MathAbs(c.l.a[i] - pc)));
      sum += tr;
   }
   return sum / 14.0;
}

double AvgBody(CandleList &c, int k)
{
   int from = MathMax(0, k - 10);
   double s = 0;
   for(int j = from; j < k; j++) s += MathAbs(c.c.a[j] - c.o.a[j]);
   return k > from ? s / (k - from) : 0;
}
// a strong candle: a real body (at least half of its range) at least as big as the recent average body
bool IsStrong(CandleList &c, int k, bool up)
{
   double b = up ? c.c.a[k] - c.o.a[k] : c.o.a[k] - c.c.a[k];
   double r = c.h.a[k] - c.l.a[k];
   return b > 0 && r > 0 && b >= 0.5 * r && b >= AvgBody(c, k);
}
bool IsStrongRed(CandleList &c, int k)
{
   double body = c.o.a[k] - c.c.a[k];
   double range = c.h.a[k] - c.l.a[k];
   if(!(body > 0) || !(range > 0) || body < SMC_STRONG_BODY * range) return false;
   return body >= AvgBody(c, k);
}

int LastConfirmed(IVec &arr, int k)
{
   int best = -1;
   for(int q = 0; q < arr.n; q++)
   {
      if(arr.a[q] + 3 <= k - 1) best = arr.a[q];
      else break;
   }
   return best;
}

// ---- who is in control (full reading: the side, the line the other side must close beyond, and the small marks drawn on the chart)
struct SmcEvt { long time; double price; bool above; bool green; int code; };
#ifdef __MQL5__
#define EVARR SmcEvt &ev[]
#else
#define EVARR SmcEvt *ev
#endif   // code: 1 BC 2 SC 3 SWL 4 SWH 5 BR 6 SR 7 SO 8 RL 9 RH
#define SMC_EVT_MAX 400
struct SmcControl
{
   int    who;           // 1 buyers, -1 sellers, 0 nobody
   long   since;
   bool   hasFlip;
   double flipPrice;
   long   flipTime;
   int    flipKind;      // 1 LAST LOWER HIGH, 2 LAST HIGH, 3 LAST HIGHER LOW, 4 LAST LOW
   int    nEvents;
   SmcEvt events[9];
};

void AddEvt(EVARR, int &cnt, long t, double price, bool above, bool green, int code)
{
   if(cnt >= SMC_EVT_MAX) return;
   ev[cnt].time = t; ev[cnt].price = price; ev[cnt].above = above; ev[cnt].green = green; ev[cnt].code = code;
   cnt++;
}

double CBody(CandleList &c, int k) { return MathAbs(c.c.a[k] - c.o.a[k]); }
double CRange(CandleList &c, int k) { return c.h.a[k] - c.l.a[k]; }

void ReadControlFull(CandleList &c, int n, double a, SmcControl &out)
{
   out.who = 0; out.since = 0; out.hasFlip = false; out.flipPrice = 0; out.flipTime = 0; out.flipKind = 0; out.nEvents = 0;
   if(n < 40 || !(a > 0)) return;
   IVec ph, pl;
   PivotHighs(c, n, ph);
   PivotLows(c, n, pl);
   SmcEvt ev[SMC_EVT_MAX];
   int ne = 0;
   int who = 0;
   int since = -1;
   double sinceLevel = 0;
   for(int k = 6; k < n; k++)
   {
      int hIdx = LastConfirmed(ph, k);
      int lIdx = LastConfirmed(pl, k);
      if(who != 1 && hIdx >= 0 && c.c.a[k] > c.h.a[hIdx] + 0.05 * a)
      {
         double level = c.h.a[hIdx];
         bool holds = (k + 1 < n && c.c.a[k + 1] > level) || IsStrong(c, k, true);
         if(holds) { who = 1; since = k; sinceLevel = level; AddEvt(ev, ne, c.t.a[k], c.l.a[k], false, true, 1); }
      }
      else if(who != -1 && lIdx >= 0 && c.c.a[k] < c.l.a[lIdx] - 0.05 * a)
      {
         double level = c.l.a[lIdx];
         bool holds = (k + 1 < n && c.c.a[k + 1] < level) || IsStrong(c, k, false);
         if(holds) { who = -1; since = k; sinceLevel = level; AddEvt(ev, ne, c.t.a[k], c.h.a[k], true, false, 2); }
      }
   }
   out.who = who;
   out.since = since >= 0 ? c.t.a[since] : 0;
   // the line the other side must close beyond
   if(who == -1)
   {
      int i = LastConfirmed(ph, n);
      if(i >= 0)
      {
         int prev = -1;
         for(int q = 0; q < ph.n; q++) if(ph.a[q] < i) prev = ph.a[q];
         bool lower = (prev < 0) || c.h.a[i] < c.h.a[prev];
         out.hasFlip = true; out.flipPrice = c.h.a[i]; out.flipTime = c.t.a[i]; out.flipKind = lower ? 1 : 2;
      }
   }
   else if(who == 1)
   {
      int i = LastConfirmed(pl, n);
      if(i >= 0)
      {
         int prev = -1;
         for(int q = 0; q < pl.n; q++) if(pl.a[q] < i) prev = pl.a[q];
         bool higher = (prev < 0) || c.l.a[i] > c.l.a[prev];
         out.hasFlip = true; out.flipPrice = c.l.a[i]; out.flipTime = c.t.a[i]; out.flipKind = higher ? 3 : 4;
      }
   }
   int from = MathMax(6, n - 130);
   // sweeps: a wick takes out a swing low / high and the candle closes back
   IVec sweepsLow, sweepsHigh;
   for(int q = 0; q < pl.n; q++)
   {
      int p = pl.a[q];
      for(int k = p + 4; k < n; k++)
      {
         if(c.c.a[k] < c.l.a[p]) break;
         if(c.l.a[k] < c.l.a[p]) { if(k >= from) sweepsLow.Add(k); break; }
      }
   }
   for(int q = 0; q < ph.n; q++)
   {
      int p = ph.a[q];
      for(int k = p + 4; k < n; k++)
      {
         if(c.c.a[k] > c.h.a[p]) break;
         if(c.h.a[k] > c.h.a[p]) { if(k >= from) sweepsHigh.Add(k); break; }
      }
   }
   // unique, keep the last two (order of first appearance)
   IVec uLow, uHigh;
   for(int q = 0; q < sweepsLow.n; q++) { bool f = false; for(int z = 0; z < uLow.n; z++) if(uLow.a[z] == sweepsLow.a[q]) f = true; if(!f) uLow.Add(sweepsLow.a[q]); }
   for(int q = 0; q < sweepsHigh.n; q++) { bool f = false; for(int z = 0; z < uHigh.n; z++) if(uHigh.a[z] == sweepsHigh.a[q]) f = true; if(!f) uHigh.Add(sweepsHigh.a[q]); }
   int sl0 = MathMax(0, uLow.n - 2), sh0 = MathMax(0, uHigh.n - 2);
   for(int q = sl0; q < uLow.n; q++) { int k = uLow.a[q]; AddEvt(ev, ne, c.t.a[k], c.l.a[k], false, true, 3); }
   for(int q = sh0; q < uHigh.n; q++) { int k = uHigh.a[q]; AddEvt(ev, ne, c.t.a[k], c.h.a[k], true, false, 4); }
   // the reaction: the first strong candle the other way, right after a sweep
   for(int q = sl0; q < uLow.n; q++)
   {
      int k = uLow.a[q];
      for(int j = k; j <= MathMin(n - 1, k + 4); j++)
         if(IsStrong(c, j, true)) { AddEvt(ev, ne, c.t.a[j], c.l.a[j], false, true, 5); break; }
   }
   for(int q = sh0; q < uHigh.n; q++)
   {
      int k = uHigh.a[q];
      for(int j = k; j <= MathMin(n - 1, k + 4); j++)
         if(IsStrong(c, j, false)) { AddEvt(ev, ne, c.t.a[j], c.h.a[j], true, false, 6); break; }
   }
   // strong sell-off / strong rally: the biggest big-body candle of the latest stretch
   int bestRed = -1, bestGreen = -1;
   for(int k = MathMax(6, n - 80); k < n; k++)
   {
      bool big = CBody(c, k) >= 1.8 * MathMax(AvgBody(c, k), 0.2 * a) && CBody(c, k) >= 0.6 * CRange(c, k);
      if(!big) continue;
      if(c.c.a[k] < c.o.a[k] && (bestRed < 0 || CBody(c, k) > CBody(c, bestRed))) bestRed = k;
      if(c.c.a[k] > c.o.a[k] && (bestGreen < 0 || CBody(c, k) > CBody(c, bestGreen))) bestGreen = k;
   }
   if(bestRed >= 0) AddEvt(ev, ne, c.t.a[bestRed], c.h.a[bestRed], true, false, 7);
   if(bestGreen >= 0) AddEvt(ev, ne, c.t.a[bestGreen], c.l.a[bestGreen], false, true, 8);
   // retest: after control changed, did price come back to the broken line and hold (or fail)?
   if(who != 0 && since >= 0)
   {
      for(int j = since + 1; j < n; j++)
      {
         if(who == 1)
         {
            if(c.c.a[j] < sinceLevel - 0.05 * a) break;
            if(c.l.a[j] <= sinceLevel + 0.25 * a && c.c.a[j] > sinceLevel)
            {
               if(j >= from) AddEvt(ev, ne, c.t.a[j], c.l.a[j], false, true, 9);
               break;
            }
         }
         else
         {
            if(c.c.a[j] > sinceLevel + 0.05 * a) break;
            if(c.h.a[j] >= sinceLevel - 0.25 * a && c.c.a[j] < sinceLevel)
            {
               if(j >= from) AddEvt(ev, ne, c.t.a[j], c.h.a[j], true, false, 9);
               break;
            }
         }
      }
   }
   // oldest first (stable), keep the window, then the latest 9
   for(int x = 1; x < ne; x++)
   {
      SmcEvt t = ev[x];
      int y = x - 1;
      while(y >= 0 && ev[y].time > t.time) { ev[y + 1] = ev[y]; y--; }
      ev[y + 1] = t;
   }
   long fromTime = c.t.a[from];
   SmcEvt keep[SMC_EVT_MAX];
   int nk = 0;
   for(int x = 0; x < ne; x++) if(ev[x].time >= fromTime) { keep[nk] = ev[x]; nk++; }
   int st = MathMax(0, nk - 9);
   out.nEvents = 0;
   for(int x = st; x < nk; x++) { out.events[out.nEvents] = keep[x]; out.nEvents++; }
}

// WHO IS IN CONTROL on closed candles: 1 = buyers, -1 = sellers, 0 = nobody has proven it
int ReadControl(CandleList &c, int n, double a)
{
   SmcControl ctl;
   ReadControlFull(c, n, a, ctl);
   return ctl.who;
}

// the market's latest swings (HH / HL / LH / LL) and the sentiment they give
struct SmcSwing { long time; double price; bool high; int tag; };   // tag: 1 HH, 2 HL, 3 LH, 4 LL
#ifdef __MQL5__
#define SWARR SmcSwing &sw[]
#else
#define SWARR SmcSwing *sw
#endif
void TrendOf(CandleList &c, int n, SWARR, int &nSw, int &sentiment)
{
   IVec hi, lo;
   PivotHighs(c, n, hi);
   PivotLows(c, n, lo);
   SmcSwing all[64];
   int na = 0;
   for(int pass = 0; pass < 2; pass++)
   {
      bool high = (pass == 0);
      IVec use;
      IVec src;
      if(high) { for(int q = 0; q < hi.n; q++) src.Add(hi.a[q]); } else { for(int q = 0; q < lo.n; q++) src.Add(lo.a[q]); }
      int st = MathMax(0, src.n - 6);
      for(int q = st; q < src.n; q++) use.Add(src.a[q]);
      for(int k = 1; k < use.n; k++)
      {
         double price = high ? c.h.a[use.a[k]] : c.l.a[use.a[k]];
         double prev = high ? c.h.a[use.a[k - 1]] : c.l.a[use.a[k - 1]];
         if(na >= 64) break;
         all[na].time = c.t.a[use.a[k]]; all[na].price = price; all[na].high = high;
         all[na].tag = high ? (price > prev ? 1 : 3) : (price > prev ? 2 : 4);
         na++;
      }
   }
   for(int x = 1; x < na; x++)
   {
      SmcSwing t = all[x];
      int y = x - 1;
      while(y >= 0 && all[y].time > t.time) { all[y + 1] = all[y]; y--; }
      all[y + 1] = t;
   }
   int lastH = -1, lastL = -1;
   for(int x = 0; x < na; x++) { if(all[x].high) lastH = x; else lastL = x; }
   sentiment = 0;   // 0 ranging, 1 bullish, -1 bearish
   if(lastH >= 0 && lastL >= 0)
   {
      if(all[lastH].tag == 1 && all[lastL].tag == 2) sentiment = 1;
      else if(all[lastH].tag == 3 && all[lastL].tag == 4) sentiment = -1;
   }
   int s0 = MathMax(0, na - 8);
   nSw = 0;
   for(int x = s0; x < na; x++) { sw[nSw] = all[x]; nSw++; }
}

// one possible SELL setup (a BUY is the same thing on mirrored candles)
struct SmcCore
{
   int    bosIdx, bosFromIdx, hIdx, zoneStartIdx, invalidIdx, touchIdx, missedIdx, targetIdx, triggerIdx, outcomeIdx, outcomeKind;
   double bosLevel, zoneTop, zoneBottom, targetPrice;
   bool   hasMajor;
   int    majorIdx, majorSweepIdx;
   double majorPrice;
   bool   hasMss;
   int    mssIdx;
   double mssPrice;
   bool   hasTrade;
   double entry, stopLoss, takeProfit;
   bool   hasMinor;  int minorIdx, minorSweepIdx;  double minorPrice;
   bool   hasWMajor; int wMajorIdx;  double wMajorPrice;
   bool   hasWMinor; int wMinorIdx;  double wMinorPrice;
   bool   hasPoc;  double pocPrice;  bool nearZone;
   int    ilCount;  int ilIdx[2];  double ilPrice[2];  int ilBroken[2];
};
struct SmcEv { int idx; int from; int h; double level; };

// steps 2 to 8 for one break of structure (SELL frame)
void ScanOne(CandleList &c, int n, double a, SmcEv &e, IVec &lows, IVec &highs, int nc, SmcCore &r)
{
   int bosIdx = e.idx;
   int hIdx = e.h;
   r.bosIdx = bosIdx; r.bosFromIdx = e.from; r.hIdx = hIdx; r.bosLevel = e.level;
   // 2. the zone
   double zoneTop = c.h.a[hIdx];
   int d = -1;
   for(int k = hIdx; k <= bosIdx; k++)
   {
      if(c.c.a[k] < c.o.a[k] && c.o.a[k] - c.c.a[k] >= 0.4 * a) { d = k; break; }
   }
   double zoneBottom = d >= 0 ? c.o.a[d] : c.o.a[MathMin(hIdx + 1, bosIdx)];
   zoneBottom = MathMin(zoneBottom, zoneTop - SMC_MIN_ZONE_ATR * a);
   zoneBottom = MathMax(zoneBottom, zoneTop - SMC_MAX_ZONE_ATR * a);
   r.zoneTop = zoneTop; r.zoneBottom = zoneBottom;
   r.zoneStartIdx = MathMax(0, hIdx - 2);
   // cancelled by a candle that CLOSES above the zone
   int invalidIdx = -1;
   for(int k = bosIdx + 1; k < nc; k++)
      if(c.c.a[k] > zoneTop) { invalidIdx = k; break; }
   int end = invalidIdx >= 0 ? invalidIdx : n;
   r.invalidIdx = invalidIdx;
   // 3. the retrace
   int touchIdx = -1;
   for(int k = bosIdx + 1; k < end; k++)
      if(c.h.a[k] >= zoneBottom) { touchIdx = k; break; }
   r.touchIdx = touchIdx;
   // 4. the target
   int targetIdx = hIdx;
   int tEnd = touchIdx >= 0 ? touchIdx : end - 1;
   for(int k = hIdx; k <= tEnd; k++)
      if(c.l.a[k] < c.l.a[targetIdx]) targetIdx = k;
   double targetPrice = c.l.a[targetIdx];
   r.targetIdx = targetIdx; r.targetPrice = targetPrice;
   // 5. sweeps: swing highs formed after the BOS, below the zone, that price later took out
   int touchOrEnd = touchIdx >= 0 ? touchIdx : end;
   IVec sIdx, sSw;
   DVec sPr;
   IVec oIdx;
   DVec oPr;
   for(int q = 0; q < highs.n; q++)
   {
      int p = highs.a[q];
      if(p <= bosIdx || p >= touchOrEnd || c.h.a[p] >= zoneBottom) continue;
      bool swept = false;
      for(int k = p + SMC_S + 1; k < end; k++)
      {
         if(c.h.a[k] > c.h.a[p]) { sIdx.Add(p); sPr.Add(c.h.a[p]); sSw.Add(k); swept = true; break; }
      }
      if(!swept) { oIdx.Add(p); oPr.Add(c.h.a[p]); }
   }
   int mj = -1;
   for(int s2 = 0; s2 < sIdx.n; s2++)
      if(mj < 0 || sPr.a[s2] > sPr.a[mj] || (sPr.a[s2] == sPr.a[mj] && sIdx.a[s2] > sIdx.a[mj])) mj = s2;
   int mn = -1;
   for(int s2 = 0; s2 < sIdx.n; s2++)
   {
      if(mj < 0 || s2 == mj || sPr.a[s2] >= sPr.a[mj]) continue;
      if(mn < 0 || sIdx.a[s2] < sIdx.a[mn]) mn = s2;
   }
   r.hasMajor = (mj >= 0); r.majorIdx = -1; r.majorSweepIdx = -1; r.majorPrice = 0;
   if(mj >= 0) { r.majorIdx = sIdx.a[mj]; r.majorPrice = sPr.a[mj]; r.majorSweepIdx = sSw.a[mj]; }
   r.hasMinor = (mn >= 0); r.minorIdx = -1; r.minorSweepIdx = -1; r.minorPrice = 0;
   if(mn >= 0) { r.minorIdx = sIdx.a[mn]; r.minorPrice = sPr.a[mn]; r.minorSweepIdx = sSw.a[mn]; }
   // before any sweep: the untouched swing highs below the zone are the likely traps
   int wm = -1;
   if(mj < 0)
      for(int q = 0; q < oIdx.n; q++)
         if(wm < 0 || oPr.a[q] > oPr.a[wm] || (oPr.a[q] == oPr.a[wm] && oIdx.a[q] > oIdx.a[wm])) wm = q;
   r.hasWMajor = (wm >= 0); r.wMajorIdx = wm >= 0 ? oIdx.a[wm] : -1; r.wMajorPrice = wm >= 0 ? oPr.a[wm] : 0;
   bool hasTrap = (mj >= 0) || (wm >= 0);
   double trapPrice = mj >= 0 ? sPr.a[mj] : (wm >= 0 ? oPr.a[wm] : 0);
   int wn = -1;
   if(mn < 0 && hasTrap)
      for(int q = 0; q < oIdx.n; q++)
         if(oPr.a[q] < trapPrice && (wn < 0 || oIdx.a[q] < oIdx.a[wn])) wn = q;
   r.hasWMinor = (wn >= 0); r.wMinorIdx = wn >= 0 ? oIdx.a[wn] : -1; r.wMinorPrice = wn >= 0 ? oPr.a[wn] : 0;
   // 4b. point of control of the leg: the price level most candles traded through (time spent; crypto on the site uses real volume)
   r.hasPoc = false; r.pocPrice = 0; r.nearZone = false;
   if(targetIdx > hIdx && zoneTop > targetPrice)
   {
      double step = (zoneTop - targetPrice) / 24.0;
      double hits[24];
      for(int b = 0; b < 24; b++) hits[b] = 0;
      // real volume when most candles of the leg carry it, otherwise the time spent
      int have = 0;
      for(int k = hIdx; k <= targetIdx; k++) if(c.v.a[k] > 0) have++;
      bool real = (targetIdx >= hIdx) && ((double)have >= 0.8 * (double)(targetIdx - hIdx + 1));
      // fine mode: 1-minute volume, each minute spread over its own small range (only when the minutes of the leg carry real volume)
      bool fine = false;
      if(real && g_m1n > 0)
      {
         int mins = 0, withVol = 0;
         for(int k = hIdx; k <= targetIdx; k++)
         {
            int f = FirstMinute(c.t.a[k]);
            for(int q = f; f >= 0 && q < g_m1n && (long)g_m1[q].time < c.t.a[k] + g_tfSecs; q++) { mins++; if(g_m1v[q] > 0) withVol++; }
         }
         fine = (mins > 0) && ((double)withVol >= 0.8 * (double)mins);
      }
      if(fine)
      {
         for(int k = hIdx; k <= targetIdx; k++)
         {
            int f = FirstMinute(c.t.a[k]);
            for(int q = f; f >= 0 && q < g_m1n && (long)g_m1[q].time < c.t.a[k] + g_tfSecs; q++)
            {
               double mh = g_fineMirror ? -g_m1[q].low  : g_m1[q].high;
               double ml = g_fineMirror ? -g_m1[q].high : g_m1[q].low;
               int m0 = (int)MathMax(0.0, MathFloor((ml - targetPrice) / step));
               int m1 = (int)MathMin(23.0, MathFloor((mh - targetPrice) / step));
               if(m1 < m0) continue;
               double mw = g_m1v[q] / (double)(m1 - m0 + 1);
               for(int b = m0; b <= m1; b++) hits[b] += mw;
            }
         }
      }
      else
      for(int k = hIdx; k <= targetIdx; k++)
      {
         int b0 = (int)MathMax(0.0, MathFloor((c.l.a[k] - targetPrice) / step));
         int b1 = (int)MathMin(23.0, MathFloor((c.h.a[k] - targetPrice) / step));
         double w = real ? c.v.a[k] / (double)(b1 - b0 + 1) : 1.0;
         for(int b = b0; b <= b1; b++) hits[b] += w;
      }
      int bestB = 0;
      for(int b = 1; b < 24; b++) if(hits[b] >= hits[bestB]) bestB = b;
      r.hasPoc = true;
      r.pocPrice = targetPrice + (bestB + 0.5) * step;
      r.nearZone = r.pocPrice >= zoneBottom - 0.25 * a && r.pocPrice <= zoneTop + 0.25 * a;
   }
   // 6. MSS and the entry candle
   r.hasMss = false; r.mssIdx = -1; r.mssPrice = 0;
   int triggerIdx = -1;
   if(touchIdx >= 0 && r.hasMajor)
   {
      int start = MathMax(touchIdx, r.majorSweepIdx);
      IVec after;
      for(int q = 0; q < lows.n; q++) if(lows.a[q] > start) after.Add(lows.a[q]);
      IVec consumed;
      for(int i = 0; i < n; i++) consumed.Add(0);
      int lim = MathMin(end, nc);
      for(int k = start + 1; k < lim; k++)
      {
         int cand = -1;
         for(int q = 0; q < after.n; q++)
         {
            int p = after.a[q];
            if(p + SMC_S <= k && consumed.a[p] == 0 && (cand < 0 || p > cand)) cand = p;
         }
         if(cand < 0) continue;
         r.hasMss = true; r.mssIdx = cand; r.mssPrice = c.l.a[cand];
         if(c.c.a[k] < c.l.a[cand])
         {
            if(IsStrongRed(c, k)) { triggerIdx = k; break; }
            consumed.a[cand] = 1;
         }
      }
      if(triggerIdx < 0)
      {
         int cand = -1;
         for(int q = 0; q < after.n; q++)
         {
            int p = after.a[q];
            if(p + SMC_S <= nc - 1 && consumed.a[p] == 0 && (cand < 0 || p > cand)) cand = p;
         }
         if(cand < 0) { r.hasMss = false; r.mssIdx = -1; r.mssPrice = 0; }
         else { r.hasMss = true; r.mssIdx = cand; r.mssPrice = c.l.a[cand]; }
      }
   }
   r.triggerIdx = triggerIdx;
   int missedIdx = -1;
   if(touchIdx >= 0 && triggerIdx < 0)
   {
      for(int k = touchIdx + 1; k < end; k++)
         if(c.l.a[k] < targetPrice) { missedIdx = k; break; }
   }
   r.missedIdx = missedIdx;
   // 7. internal liquidity: the swing lows made while price climbed to the zone, nearest below the entry first
   double ilRef = r.hasMss ? r.mssPrice : zoneBottom;
   IVec ilI;
   for(int q = 0; q < lows.n; q++)
   {
      int p = lows.a[q];
      if(p > bosIdx && p < touchOrEnd && c.l.a[p] < ilRef) ilI.Add(p);
   }
   for(int x = 1; x < ilI.n; x++)
   {
      int t = ilI.a[x];
      int y = x - 1;
      while(y >= 0 && c.l.a[ilI.a[y]] < c.l.a[t]) { ilI.a[y + 1] = ilI.a[y]; y--; }
      ilI.a[y + 1] = t;
   }
   r.ilCount = MathMin(2, ilI.n);
   for(int x = 0; x < 2; x++) { r.ilIdx[x] = -1; r.ilPrice[x] = 0; r.ilBroken[x] = -1; }
   for(int x = 0; x < r.ilCount; x++) { r.ilIdx[x] = ilI.a[x]; r.ilPrice[x] = c.l.a[ilI.a[x]]; }
   // 8. the trade
   r.hasTrade = false; r.entry = 0; r.stopLoss = 0; r.takeProfit = 0; r.outcomeIdx = -1; r.outcomeKind = 0;
   if(touchIdx >= 0 && (triggerIdx >= 0 || r.hasMss))
   {
      int upTo = triggerIdx >= 0 ? triggerIdx : n - 1;
      double hh = zoneTop;
      for(int k = touchIdx; k <= upTo; k++) hh = MathMax(hh, c.h.a[k]);
      r.stopLoss = hh + SMC_SL_BUFFER_ATR * a;
      r.takeProfit = targetPrice;
      r.entry = triggerIdx >= 0 ? c.c.a[triggerIdx] : r.mssPrice;
      r.hasTrade = true;
   }
   if(triggerIdx >= 0 && r.hasTrade)
   {
      for(int k = triggerIdx + 1; k < n; k++)
      {
         bool stopHit = c.h.a[k] >= r.stopLoss;
         bool tpHit = c.l.a[k] <= r.takeProfit;
         if(stopHit || tpHit) { r.outcomeIdx = k; r.outcomeKind = stopHit ? 1 : 2; break; }
      }
   }
   if(triggerIdx >= 0 && r.hasTrade)
   {
      for(int x = 0; x < r.ilCount; x++)
         for(int k = triggerIdx + 1; k < n; k++)
            if(c.l.a[k] <= r.ilPrice[x]) { r.ilBroken[x] = k; break; }
   }
}

// the SELL rule on a series: one SmcCore for each of the latest qualifying breaks of structure (newest first). Returns how many.
int ScanSell(CandleList &c, int n, double a, int liveIdx, SMCARR, int maxOut)
{
   int nc = liveIdx >= 0 ? liveIdx : n;
   IVec lows, highs;
   PivotLows(c, nc, lows);
   PivotHighs(c, nc, highs);
   SmcEv evs[SMC_EV_MAX];
   int ne = 0;
   for(int q = 0; q < lows.n; q++)
   {
      int L = lows.a[q];
      int i = -1;
      for(int k = L + SMC_S + 1; k < nc; k++)
         if(c.c.a[k] < c.l.a[L]) { i = k; break; }
      if(i < 0 || (n - 1 - i > SMC_BOS_MAX_AGE)) continue;
      int h = -1;
      for(int k = L + 1; k < i; k++)
         if(h < 0 || c.h.a[k] >= c.h.a[h]) h = k;
      if(h < 0) continue;
      double lowest = c.l.a[h];
      for(int k = h; k <= i; k++) lowest = MathMin(lowest, c.l.a[k]);
      if(c.h.a[h] - lowest < SMC_MIN_LEG_ATR * a) continue;
      if(ne >= SMC_EV_MAX) break;
      evs[ne].idx = i; evs[ne].level = c.l.a[L]; evs[ne].from = L; evs[ne].h = h;
      ne++;
   }
   // newest break first (a later swing first on a tie), one per break candle
   for(int x = 1; x < ne; x++)
   {
      SmcEv t = evs[x];
      int y = x - 1;
      while(y >= 0 && (evs[y].idx < t.idx || (evs[y].idx == t.idx && evs[y].from < t.from)))
      { evs[y + 1] = evs[y]; y--; }
      evs[y + 1] = t;
   }
   int cnt = 0;
   int lastIdx = -1000000;
   for(int x = 0; x < ne && cnt < SMC_MAX_SETUPS && cnt < maxOut; x++)
   {
      if(evs[x].idx == lastIdx) continue;
      lastIdx = evs[x].idx;
      ScanOne(c, n, a, evs[x], lows, highs, nc, out[cnt]);
      cnt++;
   }
   return cnt;
}

// ---- the answer of the engine
struct SmcResult
{
   bool   found;       // a setup was picked
   int    control;     // 1 buyers, -1 sellers, 0 nobody
   bool   isBuy;
   int    state;
   bool   hasRef;      // an entry level exists (the plan, or the entry area)
   double entry, stopLoss, takeProfit;
   long   refFromTime;
   long   zoneStartTime;
   double zoneTop, zoneBottom;
   double bosLevel, targetPrice;
   bool   touched;
   long   lastClosedTime;
   // ---- everything the chart shows
   long   bosFrom, bosTo, targetFrom;
   bool   hasMinor;  double minorPrice;  long minorFrom, minorTo;  bool minorPending;
   bool   hasMajor;  double majorPrice;  long majorFrom, majorTo;  bool majorPending;   // majorTo = the sweep (the LS mark)
   bool   hasPoc;    double pocPrice;    long pocFrom;  bool pocNear;
   bool   hasMss;    double mssPrice;    long mssFrom, mssTo;
   int    ilCount;   double ilPrice[2];  long ilFrom[2];  long ilTo[2];  bool ilBroken[2];
   bool   hasPlan;   bool planned;       // the trade box (entry, stop, target) once the zone was touched
   bool   hasArea;                       // the entry area before there is a plan
   bool   hasPartial; double partialTp;  // the first take profit (POC)
   long   entryTime;  long exitTime;  int exitKind;   // exitKind: 1 stop, 2 target
   int    sentiment;  int nSwings;  SmcSwing swings[8];
   SmcControl ctl;
};

void ClearResult(SmcResult &o)
{
   o.found = false; o.control = 0; o.isBuy = false; o.state = ST_NONE; o.hasRef = false;
   o.entry = 0; o.stopLoss = 0; o.takeProfit = 0; o.refFromTime = 0; o.zoneStartTime = 0; o.zoneTop = 0; o.zoneBottom = 0;
   o.bosLevel = 0; o.targetPrice = 0; o.touched = false; o.lastClosedTime = 0;
   o.bosFrom = 0; o.bosTo = 0; o.targetFrom = 0;
   o.hasMinor = false; o.minorPrice = 0; o.minorFrom = 0; o.minorTo = 0; o.minorPending = false;
   o.hasMajor = false; o.majorPrice = 0; o.majorFrom = 0; o.majorTo = 0; o.majorPending = false;
   o.hasPoc = false; o.pocPrice = 0; o.pocFrom = 0; o.pocNear = false;
   o.hasMss = false; o.mssPrice = 0; o.mssFrom = 0; o.mssTo = 0;
   o.ilCount = 0;
   for(int i = 0; i < 2; i++) { o.ilPrice[i] = 0; o.ilFrom[i] = 0; o.ilTo[i] = 0; o.ilBroken[i] = false; }
   o.hasPlan = false; o.planned = false; o.hasArea = false; o.hasPartial = false; o.partialTp = 0;
   o.entryTime = 0; o.exitTime = 0; o.exitKind = 0;
   o.sentiment = 0; o.nSwings = 0;
   o.ctl.who = 0; o.ctl.since = 0; o.ctl.hasFlip = false; o.ctl.flipPrice = 0; o.ctl.flipTime = 0; o.ctl.flipKind = 0; o.ctl.nEvents = 0;
}

// closed: closed candles, oldest first. hasForming/f*: the candle still forming. now: seconds (same clock as the candle times).
void AnalyseSmc(CandleList &closedAll, bool hasForming, long ftime, double fo, double fh, double fl, double fc, long now, SmcResult &out)
{
   ClearResult(out);
   // the latest 400 closed candles
   CandleList c;
   int from = MathMax(0, closedAll.n - SMC_MAX_CANDLES);
   for(int i = from; i < closedAll.n; i++) c.Add(closedAll.t.a[i], closedAll.o.a[i], closedAll.h.a[i], closedAll.l.a[i], closedAll.c.a[i], closedAll.v.a[i]);
   int n = c.n;
   if(n < SMC_MIN_CANDLES) { out.state = ST_NONE; return; }
   long lastT = c.t.a[n - 1];
   out.lastClosedTime = lastT;
   long len = c.t.a[n - 1] - c.t.a[n - 2];
   if(now > 0 && len > 0 && now - (lastT + len) > SMC_STALE_AFTER * len) { out.state = ST_STALE; return; }
   double a = AtrOf(c, n);
   if(!(a > 0)) { out.state = ST_NONE; return; }
   ReadControlFull(c, n, a, out.ctl);
   int control = out.ctl.who;
   out.control = control;
   if(control == 0) { out.state = ST_WAIT_BOS; return; }
   bool buy = (control == 1);
   // closed + the forming candle (the forming one only counts for touches and wicks)
   CandleList cs;
   for(int i = 0; i < n; i++) cs.Add(c.t.a[i], c.o.a[i], c.h.a[i], c.l.a[i], c.c.a[i], c.v.a[i]);
   int liveIdx = -1;
   if(hasForming && ftime > lastT) { cs.Add(ftime, fo, fh, fl, fc); liveIdx = n; }
   double priceNowReal = hasForming ? fc : c.c.a[n - 1];
   CandleList work;
   if(buy) MirrorInto(cs, work);
   else
   {
      for(int i = 0; i < cs.n; i++) work.Add(cs.t.a[i], cs.o.a[i], cs.h.a[i], cs.l.a[i], cs.c.a[i], cs.v.a[i]);
   }
   g_fineMirror = buy;                       // the POC reads minute candles: BUY setups are worked on a mirrored (negated) price
   int N = work.n;
   SmcCore cores[SMC_MAX_SETUPS_N];
   int cnt = ScanSell(work, N, a, liveIdx, cores, SMC_MAX_SETUPS);
   if(cnt == 0) { out.state = ST_WAIT_BOS; return; }
   // the best setup: a live trade first, then an idea still alive (the furthest along), then the zone nearest to price
   int best = -1;
   double bt = 0, bp = 0, bd = 0, bb = 0;
   double wp = buy ? -priceNowReal : priceNowReal;
   for(int q = 0; q < cnt; q++)
   {
      SmcCore k = cores[q];
      bool rrOk = k.hasTrade && k.stopLoss > k.entry && (k.entry - k.takeProfit) / (k.stopLoss - k.entry) >= SMC_MIN_RR;
      bool finishedRecently = rrOk && k.outcomeIdx >= 0 && (N - 1 - k.outcomeIdx) <= SMC_SHOW_FINISHED;
      bool live = rrOk && k.triggerIdx >= 0 && k.outcomeIdx < 0;
      bool alive = k.invalidIdx < 0 && k.outcomeIdx < 0 && k.missedIdx < 0;
      double tier = (live || finishedRecently) ? 0 : (alive ? 1 : 2);
      double progress = (k.touchIdx >= 0 ? 1 : 0) + (k.hasMajor ? 1 : 0) + (k.hasMss ? 1 : 0);
      double dist = MathMax(0.0, MathMax(k.zoneBottom - wp, wp - k.zoneTop)) / a;
      double r1 = tier;
      double r2 = tier == 1 ? -progress : 0;
      double r3 = tier == 0 ? 0 : dist;
      double r4 = -(double)k.bosIdx;
      bool better = false;
      if(best < 0) better = true;
      else if(r1 != bt) better = r1 < bt;
      else if(r2 != bp) better = r2 < bp;
      else if(r3 != bd) better = r3 < bd;
      else better = r4 < bb;
      if(better) { best = q; bt = r1; bp = r2; bd = r3; bb = r4; }
   }
   SmcCore core = cores[best];
   double sg = buy ? -1.0 : 1.0;
   out.found = true;
   out.isBuy = buy;
   // the plan (an entry candle, or the expected MSS level)
   bool plan = false;
   double risk = 0, reward = 0;
   if(core.hasTrade)
   {
      risk = core.stopLoss - core.entry;
      reward = core.entry - core.takeProfit;
      if(risk > 0 && reward > 0) plan = true;
   }
   // the state
   int state;
   double lastClose = hasForming ? fc : c.c.a[n - 1];
   double wpl = buy ? -lastClose : lastClose;
   if(core.triggerIdx >= 0 && core.outcomeIdx >= 0)
      state = core.outcomeKind == 2 ? ST_TARGET : ST_INVALID;
   else if(core.triggerIdx >= 0 && plan)
   {
      double share = (core.entry - wpl) / (core.entry - core.takeProfit);
      if(share > SMC_LATE_SHARE) state = ST_EXPIRED;
      else if(reward / risk < SMC_MIN_RR) state = ST_POOR;
      else state = ST_READY;
   }
   else if(core.triggerIdx >= 0) state = ST_POOR;
   else if(core.missedIdx >= 0) state = ST_EXPIRED;
   else if(core.invalidIdx >= 0) state = ST_INVALID;
   else if(core.touchIdx < 0) state = ST_WAIT_ZONE;
   else state = ST_SWEEP;
   out.state = state;
   out.touched = core.touchIdx >= 0;
   out.zoneStartTime = work.t.a[core.zoneStartIdx];
   double z1 = sg * core.zoneTop, z2 = sg * core.zoneBottom;
   out.zoneTop = MathMax(z1, z2); out.zoneBottom = MathMin(z1, z2);
   out.bosLevel = sg * core.bosLevel;
   out.targetPrice = sg * core.targetPrice;
   out.bosFrom = work.t.a[core.bosFromIdx]; out.bosTo = work.t.a[core.bosIdx];
   out.targetFrom = work.t.a[core.targetIdx];
   // inducements: the swept ones, or (before any sweep) the untouched swing highs that are the likely traps
   if(core.hasMinor) { out.hasMinor = true; out.minorPrice = sg * core.minorPrice; out.minorFrom = work.t.a[core.minorIdx]; out.minorTo = work.t.a[core.minorSweepIdx]; out.minorPending = false; }
   else if(core.hasWMinor) { out.hasMinor = true; out.minorPrice = sg * core.wMinorPrice; out.minorFrom = work.t.a[core.wMinorIdx]; out.minorTo = 0; out.minorPending = true; }
   if(core.hasMajor) { out.hasMajor = true; out.majorPrice = sg * core.majorPrice; out.majorFrom = work.t.a[core.majorIdx]; out.majorTo = work.t.a[core.majorSweepIdx]; out.majorPending = false; }
   else if(core.hasWMajor) { out.hasMajor = true; out.majorPrice = sg * core.wMajorPrice; out.majorFrom = work.t.a[core.wMajorIdx]; out.majorTo = 0; out.majorPending = true; }
   if(core.hasPoc) { out.hasPoc = true; out.pocPrice = sg * core.pocPrice; out.pocFrom = work.t.a[core.hIdx]; out.pocNear = core.nearZone; }
   if(core.hasMss) { out.hasMss = true; out.mssPrice = sg * core.mssPrice; out.mssFrom = work.t.a[core.mssIdx]; out.mssTo = core.triggerIdx >= 0 ? work.t.a[core.triggerIdx] : 0; }
   out.ilCount = core.ilCount;
   for(int x = 0; x < core.ilCount; x++)
   {
      out.ilPrice[x] = sg * core.ilPrice[x];
      out.ilFrom[x] = work.t.a[core.ilIdx[x]];
      out.ilBroken[x] = core.ilBroken[x] >= 0;
      out.ilTo[x] = core.ilBroken[x] >= 0 ? work.t.a[core.ilBroken[x]] : 0;
   }
   out.entryTime = core.triggerIdx >= 0 ? work.t.a[core.triggerIdx] : 0;
   if(core.outcomeIdx >= 0) { out.exitTime = work.t.a[core.outcomeIdx]; out.exitKind = core.outcomeKind == 2 ? 2 : 1; }
   // the entry level the alert waits for: the plan (once the zone was touched), otherwise the entry area
   if(plan && core.touchIdx >= 0)
   {
      out.hasRef = true; out.hasPlan = true; out.planned = core.triggerIdx < 0;
      out.entry = sg * core.entry; out.stopLoss = sg * core.stopLoss; out.takeProfit = sg * core.takeProfit;
      out.refFromTime = core.triggerIdx >= 0 ? work.t.a[core.triggerIdx] : lastT;
   }
   else if(!plan && core.triggerIdx < 0 && core.invalidIdx < 0 && core.missedIdx < 0)
   {
      double hh = core.zoneTop;
      if(core.touchIdx >= 0)
         for(int k = core.touchIdx; k < N; k++) hh = MathMax(hh, work.h.a[k]);
      double sl = hh + SMC_SL_BUFFER_ATR * a;
      if(sl > core.zoneBottom && core.zoneBottom > core.targetPrice)
      {
         out.hasRef = true; out.hasArea = true;
         out.entry = sg * core.zoneBottom; out.stopLoss = sg * sl; out.takeProfit = sg * core.targetPrice;
         out.refFromTime = lastT;
      }
   }
   // the first take profit: the POC between the entry and the target, still ahead of the last closed candle
   if(core.hasPoc && out.hasRef)
   {
      double pocPx = out.pocPrice;
      double lastCl = c.c.a[n - 1];
      bool ok = buy ? (pocPx > out.entry && pocPx < out.takeProfit && pocPx > lastCl) : (pocPx < out.entry && pocPx > out.takeProfit && pocPx < lastCl);
      if(ok) { out.hasPartial = true; out.partialTp = pocPx; }
   }
   // the market's swings (HH / HL / LH / LL)
   TrendOf(c, n, out.swings, out.nSwings, out.sentiment);
}
//==================== END OF ENGINE ====================

//==================== THE ROBOT ====================
CTrade   trade;
double   g_levels[];
string   g_names[];
string   g_symbols[];
bool     g_watchOnly[];                  // true = studied only (WatchOnlyMap)
bool IsWatchOnly(string sym) { for(int i = 0; i < ArraySize(g_symbols); i++) if(g_symbols[i] == sym) return g_watchOnly[i]; return false; }
double   g_lots[];
string   g_name;          // this chart's market name (as the site calls it)
double   g_myLots;
int      g_sessFrom = 7, g_sessTo = 21;
string   g_lastDrawKey[2];
string   g_status[2];
int      g_drawSlot = 0;      // which timeframe is drawn on this chart (0 = M5, 1 = M15)
long     g_drawNow = 0;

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
   ArrayResize(g_watchOnly, 0);
   int nMain = n;
   string wpairs[];
   int nw = StringSplit(WatchOnlyMap, ';', wpairs);
   string wpairs2[];
   int nw2 = StringSplit(WatchOnlyMap2, ';', wpairs2);
   if(nw2 > 0) { ArrayResize(wpairs, nw + nw2); for(int w2 = 0; w2 < nw2; w2++) wpairs[nw + w2] = wpairs2[w2]; nw += nw2; }
   ArrayResize(pairs, nMain + MathMax(0, nw));
   for(int w = 0; w < nw; w++) pairs[nMain + w] = wpairs[w];
   n = nMain + MathMax(0, nw);
   for(int i = 0; i < n; i++)
   {
      string kv[];
      int m = StringSplit(pairs[i], '=', kv);
      if(m != 1 && m != 2 && m != 3) continue;
      int k = ArraySize(g_names);
      ArrayResize(g_names, k + 1);
      ArrayResize(g_symbols, k + 1);
      ArrayResize(g_lots, k + 1);
      ArrayResize(g_watchOnly, k + 1);
      g_watchOnly[k] = (i >= nMain);
      g_names[k]   = Trim(kv[0]);
      g_symbols[k] = Trim(kv[m == 1 ? 0 : 1]);     // a single word is both the name and the MT5 symbol
      g_lots[k]    = (m == 3) ? StringToDouble(Trim(kv[2])) : Lots;
   }
}

// the broker's candle times are server time; sessions are in GMT
int ServerOffsetSeconds()
{
   long off = (long)TimeTradeServer() - (long)TimeGMT();
   return (int)(MathRound((double)off / 3600.0) * 3600.0);
}

bool SessionOk(long serverTime)
{
   long gmt = serverTime - ServerOffsetSeconds();
   int h = (int)((gmt / 3600) % 24);
   if(h < 0) h += 24;
   return h >= g_sessFrom && h < g_sessTo;
}

string SeenKey(string id)
{
   ulong h = 5381;
   for(int i = 0; i < StringLen(id); i++) h = h * 33 + (ulong)StringGetCharacter(id, i);
   return "epms_" + IntegerToString((long)(h % 1000000007)) + "_" + IntegerToString(StringLen(id));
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

string TfName(ENUM_TIMEFRAMES tf) { return tf == PERIOD_M5 ? "M5" : "M15"; }

string StateText(SmcResult &r)
{
   string who = r.control == 1 ? "Buyers" : (r.control == -1 ? "Sellers" : "Nobody");
   if(r.control == 0) return "no side has proven control yet";
   if(!r.found) return who + " in control: waiting for a break of structure";
   string side = r.isBuy ? "BUY" : "SELL";
   if(r.state == ST_STALE)     return "waiting for fresh candles (market closed?)";
   if(r.state == ST_WAIT_BOS)  return who + " in control: waiting for a break of structure";
   if(r.state == ST_WAIT_ZONE) return side + " zone marked, waiting for price to come back into it";
   if(r.state == ST_SWEEP)     return side + " zone touched, waiting for the sweep and the shift (MSS)";
   if(r.state == ST_READY)     return side + " entry confirmed, waiting for price at " + DoubleToString(r.entry, g_digits);
   if(r.state == ST_INVALID)   return side + " idea cancelled, waiting for a new one";
   if(r.state == ST_EXPIRED)   return side + " idea is over, waiting for a new one";
   if(r.state == ST_POOR)      return side + " reward too small, waiting";
   if(r.state == ST_TARGET)    return side + " target reached, waiting for a new one";
   return "";
}

//==================== DRAWING (the same marks as the site's chart) ====================
// colours of the site (smc-draw.ts)
color Rgb(int r, int g, int b) { return (color)(r | (g << 8) | (b << 16)); }
// a translucent colour laid over the chart background (MT5 objects have no transparency)
color Blend(int r, int g, int b, double alpha)
{
   int bg = (int)ChartGetInteger(0, CHART_COLOR_BACKGROUND);
   int br = bg & 255, bgg = (bg >> 8) & 255, bb = (bg >> 16) & 255;
   return Rgb((int)(r * alpha + br * (1 - alpha)), (int)(g * alpha + bgg * (1 - alpha)), (int)(b * alpha + bb * (1 - alpha)));
}
const color C_BOS = clrDarkTurquoise;
color C_MSS()    { return Rgb(249, 168, 212); }
color C_POC()    { return Rgb(240, 171, 252); }
color C_MAJOR()  { return Rgb(251, 191, 36); }
color C_TARGET() { return Rgb(252, 211, 77); }
color C_SWEEP()  { return Rgb(168, 85, 247); }
color C_BROKEN() { return Rgb(148, 163, 184); }
color C_ENTRY()  { return Rgb(59, 130, 246); }
color C_SL()     { return Rgb(239, 68, 68); }
color C_TP()     { return Rgb(34, 197, 94); }
color C_LINE()   { return Rgb(203, 213, 225); }
color C_UP()     { return Rgb(74, 222, 128); }
color C_DOWN()   { return Rgb(248, 113, 113); }

string g_pfx;                    // prefix of every object of the current drawing
// names written on the chart (hidden when two would be written over each other; the more important one stays)
string g_lbName[]; long g_lbTime[]; double g_lbPrice[]; int g_lbPrio[]; int g_lbW[];
int    g_nLb = 0;
// the name boxes at the right edge (like the site's price-scale tags)
string g_tgName[]; double g_tgPrice[]; int g_tgPrio[]; string g_tgText[];
int    g_nTg = 0;

void ClearDrawing()
{
   ObjectsDeleteAll(0, "EPM_D_");
   ObjectsDeleteAll(0, "EPM_TAG_");
   g_nLb = 0;
   g_nTg = 0;
}

int PrioOf(string text)
{
   if(text == "ES" || text == "EB" || text == "SL" || text == "TARGET ✓") return 1;
   if(text == "BOS" || text == "MSS") return 2;
   if(text == "MIT" || text == "MI" || text == "SSL" || text == "BSL" || text == "LS") return 3;
   if(StringFind(text, "IL-") == 0) return 4;
   if(text == "HH" || text == "HL" || text == "LH" || text == "LL" || text == "BC" || text == "RL") return 6;
   return 5;
}

void AddLabelRec(string name, long t, double price, int prio, int w)
{
   ArrayResize(g_lbName, g_nLb + 1); ArrayResize(g_lbTime, g_nLb + 1); ArrayResize(g_lbPrice, g_nLb + 1); ArrayResize(g_lbPrio, g_nLb + 1); ArrayResize(g_lbW, g_nLb + 1);
   g_lbName[g_nLb] = name; g_lbTime[g_nLb] = t; g_lbPrice[g_nLb] = price; g_lbPrio[g_nLb] = prio; g_lbW[g_nLb] = w;
   g_nLb++;
}

// a written name on the chart: anchor 0 = centred on the point, 1 = above it, 2 = below it
void PutText(string text, long t, double price, color col, int anchor, int size, bool declutter)
{
   string name = g_pfx + "txt" + IntegerToString(g_nLb) + "_" + text;
   if(!ObjectCreate(0, name, OBJ_TEXT, 0, (datetime)t, price)) return;
   ObjectSetString(0, name, OBJPROP_TEXT, text);
   ObjectSetInteger(0, name, OBJPROP_COLOR, col);
   ObjectSetInteger(0, name, OBJPROP_FONTSIZE, LabelSize);
   ObjectSetString(0, name, OBJPROP_FONT, BoldText ? "Arial Bold" : "Arial");
   ObjectSetInteger(0, name, OBJPROP_ANCHOR, anchor == 1 ? ANCHOR_LOWER : (anchor == 2 ? ANCHOR_UPPER : ANCHOR_CENTER));
   ObjectSetInteger(0, name, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, name, OBJPROP_HIDDEN, true);
   if(declutter) AddLabelRec(name, t, price, PrioOf(text), (int)(StringLen(text) * (LabelSize - 1) + 12));
}

// a line from t0 to t1 with its name written on it (a name is written once for the same level)
void Segment(double price, long t0, long t1, color col, string text, color textCol, long labelAt, int width, bool dashed, bool hidden, int secs)
{
   long to = MathMax(t1, t0 + secs);
   if(!hidden)
   {
      string name = g_pfx + "seg" + IntegerToString(ObjectsTotal(0, 0, OBJ_TREND)) + "_" + DoubleToString(price, 5);
      if(ObjectCreate(0, name, OBJ_TREND, 0, (datetime)t0, price, (datetime)to, price))
      {
         ObjectSetInteger(0, name, OBJPROP_COLOR, col);
         ObjectSetInteger(0, name, OBJPROP_STYLE, dashed ? STYLE_DASH : STYLE_SOLID);
         ObjectSetInteger(0, name, OBJPROP_WIDTH, ThinLines ? 1 : width);
         ObjectSetInteger(0, name, OBJPROP_RAY_RIGHT, false);
         ObjectSetInteger(0, name, OBJPROP_SELECTABLE, false);
         ObjectSetInteger(0, name, OBJPROP_HIDDEN, true);
      }
   }
   if(text != "")
   {
      long lt = labelAt;
      if(lt < t0) lt = t0;
      if(lt > to) lt = to;
      PutText(text, lt, price, textCol, 1, 8, true);
   }
}

// a shaded area between two prices (blended with the background, drawn behind the candles)
void Zone(long t0, long t1, double p1, double p2, color col)
{
   string name = g_pfx + "zone" + IntegerToString(ObjectsTotal(0, 0, OBJ_RECTANGLE));
   if(!ObjectCreate(0, name, OBJ_RECTANGLE, 0, (datetime)t0, p1, (datetime)t1, p2)) return;
   ObjectSetInteger(0, name, OBJPROP_COLOR, col);
   ObjectSetInteger(0, name, OBJPROP_FILL, true);
   ObjectSetInteger(0, name, OBJPROP_BACK, true);
   ObjectSetInteger(0, name, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, name, OBJPROP_HIDDEN, true);
}

// a coloured name box at the right edge, at a price (the price itself is written in it)
void AxisTag(double price, string title, color col, int prio, bool line, bool dashed)
{
   if(line)
   {
      string ln = "EPM_TAG_line" + IntegerToString(g_nTg);
      if(ObjectCreate(0, ln, OBJ_HLINE, 0, 0, price))
      {
         ObjectSetInteger(0, ln, OBJPROP_COLOR, col);
         ObjectSetInteger(0, ln, OBJPROP_STYLE, dashed ? STYLE_DASH : STYLE_SOLID);
         ObjectSetInteger(0, ln, OBJPROP_WIDTH, ThinLines ? 1 : 2);
         ObjectSetInteger(0, ln, OBJPROP_SELECTABLE, false);
         ObjectSetInteger(0, ln, OBJPROP_HIDDEN, true);
         ObjectSetInteger(0, ln, OBJPROP_BACK, true);
      }
   }
   string name = "EPM_TAG_box" + IntegerToString(g_nTg);
   if(!ObjectCreate(0, name, OBJ_EDIT, 0, 0, 0)) return;
   ObjectSetString(0, name, OBJPROP_TEXT, title + "  " + DoubleToString(price, _Digits));
   ObjectSetInteger(0, name, OBJPROP_BGCOLOR, col);
   ObjectSetInteger(0, name, OBJPROP_BORDER_COLOR, col);
   ObjectSetInteger(0, name, OBJPROP_COLOR, clrWhite);
   ObjectSetInteger(0, name, OBJPROP_FONTSIZE, LabelSize);
   ObjectSetString(0, name, OBJPROP_FONT, BoldText ? "Arial Bold" : "Arial");
   ObjectSetInteger(0, name, OBJPROP_READONLY, true);
   ObjectSetInteger(0, name, OBJPROP_ALIGN, ALIGN_CENTER);
   ObjectSetInteger(0, name, OBJPROP_XSIZE, (int)(StringLen(title + "  " + DoubleToString(price, _Digits)) * (LabelSize * 0.85 + 1.0) + 16));
   ObjectSetInteger(0, name, OBJPROP_YSIZE, LabelSize + 10);
   ObjectSetInteger(0, name, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, name, OBJPROP_HIDDEN, true);
   ArrayResize(g_tgName, g_nTg + 1); ArrayResize(g_tgPrice, g_nTg + 1); ArrayResize(g_tgPrio, g_nTg + 1); ArrayResize(g_tgText, g_nTg + 1);
   g_tgName[g_nTg] = name; g_tgPrice[g_nTg] = price; g_tgPrio[g_nTg] = prio; g_tgText[g_nTg] = title;
   g_nTg++;
}

// a small arrow mark with its name (the site's chart markers)
void Marker(long t, double price, bool above, color col, string text, double off)
{
   string name = g_pfx + "mk" + IntegerToString(g_nLb) + "_" + text;
   if(ObjectCreate(0, name, OBJ_ARROW, 0, (datetime)t, above ? price + off * 0.4 : price - off * 0.4))
   {
      ObjectSetInteger(0, name, OBJPROP_ARROWCODE, above ? 234 : 233);
      ObjectSetInteger(0, name, OBJPROP_COLOR, col);
      ObjectSetInteger(0, name, OBJPROP_ANCHOR, above ? ANCHOR_BOTTOM : ANCHOR_TOP);
      ObjectSetInteger(0, name, OBJPROP_WIDTH, 1);
      ObjectSetInteger(0, name, OBJPROP_SELECTABLE, false);
      ObjectSetInteger(0, name, OBJPROP_HIDDEN, true);
   }
   PutText(text, t, above ? price + off * 1.9 : price - off * 1.9, col, above ? 1 : 2, 8, true);
}

// two names that would be written over each other: the less important one is hidden. Runs again when the chart is moved or zoomed.
void Declutter()
{
   int w = (int)ChartGetInteger(0, CHART_WIDTH_IN_PIXELS);
   // the name boxes at the right edge
   int order[];
   ArrayResize(order, g_nTg);
   for(int i = 0; i < g_nTg; i++) order[i] = i;
   for(int x = 1; x < g_nTg; x++)
   {
      int t = order[x];
      int y = x - 1;
      while(y >= 0 && g_tgPrio[order[y]] > g_tgPrio[t]) { order[y + 1] = order[y]; y--; }
      order[y + 1] = t;
   }
   int takenY[];
   ArrayResize(takenY, 0);
   for(int q = 0; q < g_nTg; q++)
   {
      int i = order[q];
      int px = 0, py = 0;
      bool ok = ChartTimePriceToXY(0, 0, (datetime)TimeCurrent(), g_tgPrice[i], px, py);
      bool clash = false;
      if(ok) for(int z = 0; z < ArraySize(takenY); z++) if(MathAbs(takenY[z] - py) < LabelSize + 11) clash = true;
      bool show = ok && (!clash || g_tgPrio[i] == 1);
      ObjectSetInteger(0, g_tgName[i], OBJPROP_TIMEFRAMES, show ? OBJ_ALL_PERIODS : OBJ_NO_PERIODS);
      if(show)
      {
         int bw = (int)ObjectGetInteger(0, g_tgName[i], OBJPROP_XSIZE);
         ObjectSetInteger(0, g_tgName[i], OBJPROP_XDISTANCE, MathMax(0, w - bw - 2));
         ObjectSetInteger(0, g_tgName[i], OBJPROP_YDISTANCE, py - (LabelSize + 10) / 2);
         int k = ArraySize(takenY);
         ArrayResize(takenY, k + 1);
         takenY[k] = py;
      }
   }
   // the names written on the chart
   int ord2[];
   ArrayResize(ord2, g_nLb);
   for(int i = 0; i < g_nLb; i++) ord2[i] = i;
   for(int x = 1; x < g_nLb; x++)
   {
      int t = ord2[x];
      int y = x - 1;
      while(y >= 0 && (g_lbPrio[ord2[y]] > g_lbPrio[t] || (g_lbPrio[ord2[y]] == g_lbPrio[t] && g_lbTime[ord2[y]] < g_lbTime[t]))) { ord2[y + 1] = ord2[y]; y--; }
      ord2[y + 1] = t;
   }
   int bx0[], bx1[], by0[], by1[];
   ArrayResize(bx0, 0); ArrayResize(bx1, 0); ArrayResize(by0, 0); ArrayResize(by1, 0);
   for(int q = 0; q < g_nLb; q++)
   {
      int i = ord2[q];
      int px = 0, py = 0;
      bool ok = ChartTimePriceToXY(0, 0, (datetime)g_lbTime[i], g_lbPrice[i], px, py);
      if(!ok) { ObjectSetInteger(0, g_lbName[i], OBJPROP_TIMEFRAMES, OBJ_ALL_PERIODS); continue; }
      int hw = g_lbW[i] / 2 + 4;
      int x0 = px - hw, x1 = px + hw, y0 = py - 14, y1 = py + 14;
      bool clash = false;
      for(int z = 0; z < ArraySize(bx0); z++) if(x0 < bx1[z] && bx0[z] < x1 && y0 < by1[z] && by0[z] < y1) clash = true;
      bool show = !clash || g_lbPrio[i] == 1;
      ObjectSetInteger(0, g_lbName[i], OBJPROP_TIMEFRAMES, show ? OBJ_ALL_PERIODS : OBJ_NO_PERIODS);
      if(show)
      {
         int k = ArraySize(bx0);
         ArrayResize(bx0, k + 1); ArrayResize(bx1, k + 1); ArrayResize(by0, k + 1); ArrayResize(by1, k + 1);
         bx0[k] = x0; bx1[k] = x1; by0[k] = y0; by1[k] = y1;
      }
   }
   ChartRedraw();
}

// the whole drawing of one setup, like the site
void DrawAll(SmcResult &r, int secs, long lastT)
{
   ClearDrawing();
   g_pfx = "EPM_D_";
   long gutter = lastT + (long)secs * 40;
   long endT = gutter;
   double vis = ChartGetDouble(0, CHART_PRICE_MAX) - ChartGetDouble(0, CHART_PRICE_MIN);
   double off = vis > 0 ? vis * 0.03 : _Point * 20;
   color bgc = (color)ChartGetInteger(0, CHART_COLOR_BACKGROUND);
   if(r.ctl.who != 0)
   {
      // who is in control: written in the corner
      string cn = "EPM_D_ctl";
      if(ObjectCreate(0, cn, OBJ_LABEL, 0, 0, 0))
      {
         ObjectSetString(0, cn, OBJPROP_TEXT, r.ctl.who == 1 ? "BUYERS IN CONTROL" : "SELLERS IN CONTROL");
         ObjectSetInteger(0, cn, OBJPROP_COLOR, r.ctl.who == 1 ? C_UP() : C_DOWN());
         ObjectSetInteger(0, cn, OBJPROP_FONTSIZE, LabelSize + 1);
         ObjectSetString(0, cn, OBJPROP_FONT, "Consolas");
         ObjectSetInteger(0, cn, OBJPROP_CORNER, CORNER_RIGHT_LOWER);
         ObjectSetInteger(0, cn, OBJPROP_ANCHOR, ANCHOR_RIGHT_LOWER);
         ObjectSetInteger(0, cn, OBJPROP_XDISTANCE, 12);
         ObjectSetInteger(0, cn, OBJPROP_YDISTANCE, 24);
         ObjectSetInteger(0, cn, OBJPROP_SELECTABLE, false);
         ObjectSetInteger(0, cn, OBJPROP_HIDDEN, true);
      }
      // the line the other side must close beyond
      if(r.ctl.hasFlip)
      {
         Segment(r.ctl.flipPrice, r.ctl.flipTime, endT, clrWhite, "", clrWhite, lastT, 2, true, false, secs);
         string fk = r.ctl.flipKind == 1 ? "LAST LOWER HIGH" : (r.ctl.flipKind == 2 ? "LAST HIGH" : (r.ctl.flipKind == 3 ? "LAST HIGHER LOW" : "LAST LOW"));
         AxisTag(r.ctl.flipPrice, fk, Rgb(102, 102, 102), 2, false, false);
      }
      // the small marks read from the candles
      for(int i = 0; i < r.ctl.nEvents; i++)
      {
         string t = "BC";
         int code = r.ctl.events[i].code;
         if(code == 2) t = "SC"; else if(code == 3) t = "SWL"; else if(code == 4) t = "SWH"; else if(code == 5) t = "BR";
         else if(code == 6) t = "SR"; else if(code == 7) t = "SO"; else if(code == 8) t = "RL"; else if(code == 9) t = "RH";
         Marker(r.ctl.events[i].time, r.ctl.events[i].price, r.ctl.events[i].above, r.ctl.events[i].green ? C_UP() : C_DOWN(), t, off);
      }
   }
   if(!r.found) { Declutter(); return; }
   bool sell = !r.isBuy;
   // ---- the zone
   color zFill = sell ? Blend(248, 152, 136, 0.26) : Blend(112, 216, 184, 0.24);
   color zEdge = sell ? Rgb(248, 152, 136) : Rgb(112, 216, 184);
   Zone(r.zoneStartTime, endT, r.zoneBottom, r.zoneTop, zFill);
   Segment(r.zoneTop, r.zoneStartTime, endT, zEdge, "", zEdge, lastT, 1, false, false, secs);
   Segment(r.zoneBottom, r.zoneStartTime, endT, zEdge, "", zEdge, lastT, 1, false, false, secs);
   string zlabel = (sell ? "SELL" : "BUY") + " ENTRY AREA · " + (sell ? "SUPPLY" : "DEMAND") + " ZONE · " + (r.touched ? "MITIGATED" : "UNMITIGATED");
   PutText(zlabel, lastT + (long)secs * 21, (r.zoneTop + r.zoneBottom) / 2, clrWhite, 0, 8, false);
   // ---- BOS, the target, the inducements and the sweep
   Segment(r.bosLevel, r.bosFrom, r.bosTo, C_BOS, "BOS", C_BOS, (r.bosFrom + r.bosTo) / 2, 2, false, false, secs);
   Segment(r.targetPrice, r.targetFrom, endT, C_TARGET(), sell ? "SSL" : "BSL", C_TARGET(), lastT - (long)secs * 20, 1, false, false, secs);
   if(r.hasMinor)
   {
      long to = r.minorTo > 0 ? r.minorTo : (r.minorPending ? endT : lastT);
      Segment(r.minorPrice, r.minorFrom, to, clrWhite, "MI", clrWhite, (r.minorFrom + to) / 2, 1, r.minorPending, false, secs);
   }
   if(r.hasMajor)
   {
      long to = r.majorTo > 0 ? r.majorTo : (r.majorPending ? endT : lastT);
      Segment(r.majorPrice, r.majorFrom, to, C_MAJOR(), "MIT", C_MAJOR(), (r.majorFrom + to) / 2, 2, r.majorPending, false, secs);
      if(!r.majorPending) Marker(r.majorTo, r.majorPrice, sell, C_SWEEP(), "LS", off);
   }
   // ---- POC: the most-traded price of the drop (bold when it sits in the zone)
   if(r.hasPoc)
   {
      Segment(r.pocPrice, r.pocFrom, endT, C_POC(), "", C_POC(), lastT, r.pocNear ? 2 : 1, !r.pocNear, false, secs);
      AxisTag(r.pocPrice, r.pocNear ? "POC + ZONE" : "POC", Rgb(96, 68, 101), 2, false, false);
   }
   // ---- MSS and the internal liquidity
   if(r.hasMss)
   {
      long to = r.mssTo > 0 ? r.mssTo : endT;
      Segment(r.mssPrice, r.mssFrom, to, C_MSS(), "MSS", C_MSS(), (r.mssFrom + (r.mssTo > 0 ? r.mssTo : lastT)) / 2, 2, false, false, secs);
   }
   for(int i = 0; i < r.ilCount; i++)
   {
      long to = r.ilTo[i] > 0 ? r.ilTo[i] : endT;
      string nm = "IL-" + IntegerToString(i + 1) + (r.ilBroken[i] ? " broken" : "");
      Segment(r.ilPrice[i], r.ilFrom[i], to, r.ilBroken[i] ? C_BROKEN() : C_LINE(), nm, r.ilBroken[i] ? C_BROKEN() : Rgb(226, 232, 240), lastT - (long)secs * 10, 1, r.ilBroken[i], false, secs);
   }
   // ---- the trade box and its tags
   if(r.hasRef && r.hasPlan)
   {
      bool faint = r.planned;
      Zone(r.refFromTime, endT, r.entry, r.takeProfit, faint ? Blend(45, 212, 191, 0.10) : Blend(45, 212, 191, 0.22));
      Zone(r.refFromTime, endT, r.entry, r.stopLoss, faint ? Blend(245, 158, 11, 0.08) : Blend(245, 158, 11, 0.18));
      double rr = MathAbs(r.takeProfit - r.entry) / (MathAbs(r.stopLoss - r.entry) > 0 ? MathAbs(r.stopLoss - r.entry) : 1.0);
      AxisTag(r.entry, faint ? "Entry " + (sell ? "SELL" : "BUY") + " (planned, on MSS break)" : "ENTRY " + (sell ? "SELL" : "BUY"), C_ENTRY(), 1, true, faint);
      AxisTag(r.stopLoss, "SL", C_SL(), 1, true, false);
      AxisTag(r.takeProfit, "TP · RR 1:" + DoubleToString(rr, 1), C_TP(), 1, true, false);
   }
   else if(r.hasRef && r.hasArea)
   {
      Zone(r.refFromTime, endT, r.entry, r.takeProfit, Blend(45, 212, 191, 0.10));
      Zone(r.refFromTime, endT, r.entry, r.stopLoss, Blend(245, 158, 11, 0.08));
      double rr = MathAbs(r.takeProfit - r.entry) / (MathAbs(r.stopLoss - r.entry) > 0 ? MathAbs(r.stopLoss - r.entry) : 1.0);
      AxisTag(r.entry, (sell ? "SELL" : "BUY") + " ENTRY AREA", C_ENTRY(), 1, true, true);
      AxisTag(r.stopLoss, "SL (idea fails)", C_SL(), 1, true, true);
      AxisTag(r.takeProfit, "TP · RR 1:" + DoubleToString(rr, 1), C_TP(), 1, true, true);
   }
   if(r.hasPartial) AxisTag(r.partialTp, "TP1 · POC", Rgb(96, 68, 101), 3, true, true);
   if(r.entryTime > 0) Marker(r.entryTime, r.entry, sell, C_ENTRY(), sell ? "ES" : "EB", off);
   if(r.exitTime > 0) Marker(r.exitTime, r.exitKind == 2 ? r.takeProfit : r.stopLoss, r.exitKind == 2 ? !sell : sell, r.exitKind == 2 ? C_TP() : C_SL(), r.exitKind == 2 ? "TARGET ✓" : "SL", off);
   // ---- the market's swings: HH / HL (rising) green, LH / LL (falling) red
   for(int i = 0; i < r.nSwings; i++)
   {
      int tg = r.swings[i].tag;
      string t = tg == 1 ? "HH" : (tg == 2 ? "HL" : (tg == 3 ? "LH" : "LL"));
      bool rising = (tg == 1 || tg == 2);
      PutText(t, r.swings[i].time, r.swings[i].high ? r.swings[i].price + off * 0.5 : r.swings[i].price - off * 0.5, rising ? C_UP() : C_DOWN(), r.swings[i].high ? 1 : 2, 8, true);
   }
   Declutter();
}


//==================== ABR: the list of short names (same as the site) ====================
bool g_abrOpen = false;
void BuildAbr()
{
   ObjectsDeleteAll(0, "EPM_ABR_");
   if(!g_abrOpen) return;
   string k[] = {"BC","SC","BR","SR","SO","RL","SWL","SWH","RH","HH","HL","LH","LL","LS","BOS","POC","IL","MIT","MI","SEA","BEA","SZ","DZ","MTG","UMT","SSL","BSL"};
   string v[] = {"Buyers confirmed","Sellers confirmed","Buyers react","Sellers react","Strong sell-off","Strong rally","Sweep of the low","Sweep of the high","Retest held","Higher high","Higher low","Lower high","Lower low","Liquidity sweep","Break of structure","Point of control","Internal liquidity","Major inducement (trap)","Minor inducement","Sell entry area","Buy entry area","Supply zone","Demand zone","Mitigated","Unmitigated","Sell side liquidity","Buy side liquidity"};
   int n = ArraySize(k);
   string bg = "EPM_ABR_bg";
   if(ObjectCreate(0, bg, OBJ_RECTANGLE_LABEL, 0, 0, 0))
   {
      ObjectSetInteger(0, bg, OBJPROP_XDISTANCE, 8);
      ObjectSetInteger(0, bg, OBJPROP_YDISTANCE, 62);
      ObjectSetInteger(0, bg, OBJPROP_XSIZE, 226);
      ObjectSetInteger(0, bg, OBJPROP_YSIZE, 14 + n * 15);
      ObjectSetInteger(0, bg, OBJPROP_BGCOLOR, Rgb(17, 21, 31));
      ObjectSetInteger(0, bg, OBJPROP_BORDER_COLOR, Rgb(52, 60, 78));
      ObjectSetInteger(0, bg, OBJPROP_SELECTABLE, false);
      ObjectSetInteger(0, bg, OBJPROP_HIDDEN, true);
   }
   for(int i = 0; i < n; i++)
   {
      for(int c = 0; c < 2; c++)
      {
         string nm = "EPM_ABR_" + IntegerToString(i) + "_" + IntegerToString(c);
         if(!ObjectCreate(0, nm, OBJ_LABEL, 0, 0, 0)) continue;
         ObjectSetString(0, nm, OBJPROP_TEXT, c == 0 ? k[i] : v[i]);
         ObjectSetInteger(0, nm, OBJPROP_COLOR, c == 0 ? Rgb(125, 211, 252) : Rgb(160, 170, 188));
         ObjectSetInteger(0, nm, OBJPROP_FONTSIZE, 8);
         ObjectSetString(0, nm, OBJPROP_FONT, "Segoe UI Semilight");
         ObjectSetInteger(0, nm, OBJPROP_XDISTANCE, c == 0 ? 18 : 66);
         ObjectSetInteger(0, nm, OBJPROP_YDISTANCE, 68 + i * 15);
         ObjectSetInteger(0, nm, OBJPROP_SELECTABLE, false);
         ObjectSetInteger(0, nm, OBJPROP_HIDDEN, true);
      }
   }
   ChartRedraw();
}

// countdown to the close of the current candle of this chart (5:00 ... 0:00, then 5:00 again; 1 minute: 0:59 ... 0:00)
void UpdateCandleTimer()
{
   if(!DrawOnChart) return;
   string nm = "EPM_TIMER";
   if(ObjectFind(0, nm) < 0)
   {
      // the card behind the clock: same look as the ABR and SCORE buttons
      string cd = "EPM_TIMERCARD";
      if(ObjectFind(0, cd) < 0 && ObjectCreate(0, cd, OBJ_RECTANGLE_LABEL, 0, 0, 0))
      {
         ObjectSetInteger(0, cd, OBJPROP_CORNER, CORNER_LEFT_UPPER);
         ObjectSetInteger(0, cd, OBJPROP_XDISTANCE, 58);
         ObjectSetInteger(0, cd, OBJPROP_YDISTANCE, 35);
         ObjectSetInteger(0, cd, OBJPROP_XSIZE, 52);
         ObjectSetInteger(0, cd, OBJPROP_YSIZE, 20);
         ObjectSetInteger(0, cd, OBJPROP_BGCOLOR, Rgb(17, 21, 31));
         ObjectSetInteger(0, cd, OBJPROP_BORDER_COLOR, Rgb(52, 60, 78));
         ObjectSetInteger(0, cd, OBJPROP_SELECTABLE, false);
         ObjectSetInteger(0, cd, OBJPROP_HIDDEN, true);
      }
      if(!ObjectCreate(0, nm, OBJ_LABEL, 0, 0, 0)) return;
      ObjectSetInteger(0, nm, OBJPROP_CORNER, CORNER_LEFT_UPPER);
      ObjectSetInteger(0, nm, OBJPROP_ANCHOR, ANCHOR_CENTER);
      ObjectSetInteger(0, nm, OBJPROP_XDISTANCE, 84);
      ObjectSetInteger(0, nm, OBJPROP_YDISTANCE, 45);
      ObjectSetInteger(0, nm, OBJPROP_FONTSIZE, 9);
      ObjectSetString(0, nm, OBJPROP_FONT, "Segoe UI Semilight");
      ObjectSetInteger(0, nm, OBJPROP_COLOR, Rgb(200, 208, 222));
      ObjectSetInteger(0, nm, OBJPROP_SELECTABLE, false);
      ObjectSetInteger(0, nm, OBJPROP_HIDDEN, true);
   }
   long barOpen = SeriesInfoInteger(_Symbol, _Period, SERIES_LASTBAR_DATE);
   if(barOpen <= 0) return;
   long left = barOpen + PeriodSeconds(_Period) - (long)TimeTradeServer();
   if(left < 0) left = 0;
   long h = left / 3600, m = (left % 3600) / 60, sec = left % 60;
   string txt = h > 0 ? StringFormat("%d:%02d:%02d", (int)h, (int)m, (int)sec) : StringFormat("%d:%02d", (int)m, (int)sec);
   if(ObjectGetString(0, nm, OBJPROP_TEXT) == txt) return;                                          // same second: nothing to draw
   ObjectSetInteger(0, nm, OBJPROP_COLOR, left <= 10 ? Rgb(251, 191, 36) : Rgb(200, 208, 222));   // amber in the last 10 seconds
   ObjectSetString(0, nm, OBJPROP_TEXT, txt);
   ChartRedraw(0);                                                                                  // paint now, so the clock ticks every second
}

// thin, flat button look shared by ABR and SCORE (open = accent)
void StyleBtn(string b, bool open)
{
   ObjectSetString(0, b, OBJPROP_FONT, "Segoe UI Semilight");
   ObjectSetInteger(0, b, OBJPROP_FONTSIZE, 8);
   ObjectSetInteger(0, b, OBJPROP_COLOR, open ? Rgb(15, 23, 42) : Rgb(200, 208, 222));
   ObjectSetInteger(0, b, OBJPROP_BGCOLOR, open ? Rgb(125, 211, 252) : Rgb(17, 21, 31));
   ObjectSetInteger(0, b, OBJPROP_BORDER_COLOR, open ? Rgb(125, 211, 252) : Rgb(52, 60, 78));
}

void MakeAbrButton()
{
   string b = "EPM_ABRBTN";
   if(ObjectFind(0, b) >= 0) return;
   if(!ObjectCreate(0, b, OBJ_BUTTON, 0, 0, 0)) return;
   ObjectSetString(0, b, OBJPROP_TEXT, "ABR");
   ObjectSetInteger(0, b, OBJPROP_XDISTANCE, 8);
   ObjectSetInteger(0, b, OBJPROP_YDISTANCE, 35);
   ObjectSetInteger(0, b, OBJPROP_XSIZE, 46);
   ObjectSetInteger(0, b, OBJPROP_YSIZE, 20);
   StyleBtn(b, false);
   ObjectSetInteger(0, b, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, b, OBJPROP_HIDDEN, true);
}


//==================== SCORE PANEL: wins and losses of every tracked signal (the SCORE button) ====================
// reads EpmSignalResults.csv (written by the tracker, shared by all charts). Win/loss = what EpmTradingBot's ladder made.
bool g_scoreOpen = false;

void MakeScoreButton()
{
   string b = "EPM_SCOREBTN";
   if(ObjectFind(0, b) >= 0) return;
   if(!ObjectCreate(0, b, OBJ_BUTTON, 0, 0, 0)) return;
   ObjectSetString(0, b, OBJPROP_TEXT, "SCORE");
   ObjectSetInteger(0, b, OBJPROP_XDISTANCE, 116);
   ObjectSetInteger(0, b, OBJPROP_YDISTANCE, 35);
   ObjectSetInteger(0, b, OBJPROP_XSIZE, 52);
   ObjectSetInteger(0, b, OBJPROP_YSIZE, 20);
   StyleBtn(b, false);
   ObjectSetInteger(0, b, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, b, OBJPROP_HIDDEN, true);
}

string ScPad(string t, int n) { while(StringLen(t) < n) t += " "; return t; }

void ScLine(int idx, string text, color c, int y0)
{
   string nm = "EPM_SC_L" + IntegerToString(idx);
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
   ObjectsDeleteAll(0, "EPM_SC_");
   if(!g_scoreOpen) return;
   long gmt = (long)TimeGMT();
   long day0 = gmt - gmt % 86400;
   MqlDateTime dt; TimeToStruct((datetime)gmt, dt);
   long week0 = day0 - (long)((dt.day_of_week + 6) % 7) * 86400;
   int n[3], w[3], l[3]; double net[3];
   ArrayInitialize(n, 0); ArrayInitialize(w, 0); ArrayInitialize(l, 0); ArrayInitialize(net, 0.0);
   string mk[]; int mn[], mw[], ml[]; double mnet[];
   int running = 0;
   int h = FileOpen("EpmSignalResults.csv", FILE_READ | FILE_CSV | FILE_ANSI | FILE_COMMON | FILE_SHARE_READ | FILE_SHARE_WRITE, ',');
   int total = 0;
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
         if(nf < 11) continue;
         if(StringFind(f[10], "so far") >= 0 || f[10] == "") { running++; continue; }
         double r = StringToDouble(f[10]);
         long t = (long)StringToTime(f[0]);
         bool win = r > 0;
         for(int p = 0; p < 3; p++)
         {
            long from = p == 0 ? day0 : (p == 1 ? week0 : 0);
            if(t < from) continue;
            n[p]++; net[p] += r;
            if(win) w[p]++; else l[p]++;
         }
         total++;
         if(t >= week0)
         {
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
   int rows = 6 + ArraySize(mk) + (ArraySize(mk) > 0 ? 1 : 0);
   string bg = "EPM_SC_BG";
   ObjectCreate(0, bg, OBJ_RECTANGLE_LABEL, 0, 0, 0);
   ObjectSetInteger(0, bg, OBJPROP_CORNER, CORNER_LEFT_UPPER);
   ObjectSetInteger(0, bg, OBJPROP_XDISTANCE, 8);
   ObjectSetInteger(0, bg, OBJPROP_YDISTANCE, 60);
   ObjectSetInteger(0, bg, OBJPROP_XSIZE, 520);
   ObjectSetInteger(0, bg, OBJPROP_YSIZE, 16 + rows * 14);
   ObjectSetInteger(0, bg, OBJPROP_BGCOLOR, Rgb(17, 21, 31));
   ObjectSetInteger(0, bg, OBJPROP_BORDER_COLOR, Rgb(52, 60, 78));
   ObjectSetInteger(0, bg, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, bg, OBJPROP_HIDDEN, true);
   // thin accent line on top: green when the week is positive, red when not
   string ac = "EPM_SC_AC";
   ObjectCreate(0, ac, OBJ_RECTANGLE_LABEL, 0, 0, 0);
   ObjectSetInteger(0, ac, OBJPROP_CORNER, CORNER_LEFT_UPPER);
   ObjectSetInteger(0, ac, OBJPROP_XDISTANCE, 8);
   ObjectSetInteger(0, ac, OBJPROP_YDISTANCE, 60);
   ObjectSetInteger(0, ac, OBJPROP_XSIZE, 520);
   ObjectSetInteger(0, ac, OBJPROP_YSIZE, 2);
   ObjectSetInteger(0, ac, OBJPROP_BGCOLOR, net[1] >= 0 ? Rgb(74, 222, 128) : Rgb(248, 113, 113));
   ObjectSetInteger(0, ac, OBJPROP_BORDER_COLOR, net[1] >= 0 ? Rgb(74, 222, 128) : Rgb(248, 113, 113));
   ObjectSetInteger(0, ac, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, ac, OBJPROP_HIDDEN, true);
   color cw = Rgb(226, 232, 240), cg = Rgb(110, 231, 160), cr = Rgb(252, 140, 140), cm = Rgb(125, 211, 252);
   int y0 = 71, i = 0;
   ScLine(i++, "SIGNAL SCORE  win = ladder profit, loss = stopped", cm, y0);
   ScLine(i++, ScRow("Today", n[0], w[0], l[0], net[0]), net[0] >= 0 ? cg : cr, y0);
   ScLine(i++, ScRow("This week", n[1], w[1], l[1], net[1]), net[1] >= 0 ? cg : cr, y0);
   ScLine(i++, ScRow("All time", n[2], w[2], l[2], net[2]), net[2] >= 0 ? cg : cr, y0);
   ScLine(i++, "Still running: " + IntegerToString(running) + "   net = % of price", cm, y0);
   if(total == 0) ScLine(i++, "No finished signals yet. Results appear once a signal is stopped or settled.", cw, y0);
   else ScLine(i++, " ", cw, y0);
   if(ArraySize(mk) > 0)
   {
      ScLine(i++, "This week by market:", cm, y0);
      for(int j = 0; j < ArraySize(mk); j++)
         ScLine(i++, ScRow(mk[j], mn[j], mw[j], ml[j], mnet[j]), mnet[j] >= 0 ? cg : cr, y0);
   }
   ChartRedraw(0);
}


//==================== FINE POC: 1-minute volume instead of 5 / 15-minute volume ====================
// The POC of a leg is the price where most was traded. A 5 or 15 minute candle only says how much traded in total, so its volume has to be
// spread over the whole candle range. With 1-minute volume (Binance / CME futures) each minute is spread over its own small range: much closer to the truth.
MqlRates g_m1[];  double g_m1v[];  int g_m1n = 0;  int g_tfSecs = 300;  bool g_fineMirror = false;
void LoadFineMinutes(long fromTime, long now)
{
   g_m1n = 0;
   if(!UseRealVolume || (g_binSym == "" && g_yahooSym == "")) return;
   RefreshVolume(2, PERIOD_M1);
   if(ArraySize(g_vb[VBI(2)].t) == 0) return;
   ArraySetAsSeries(g_m1, false);
   int n = CopyRates(g_sym, PERIOD_M1, (datetime)fromTime, (datetime)now, g_m1);
   if(n < 60) return;
   ArrayResize(g_m1v, n);
   for(int i = 0; i < n; i++) g_m1v[i] = VolumeOf(2, (long)g_m1[i].time, g_m1[i].tick_volume);
   g_m1n = n;
}
// first minute candle at or after a time (-1 = none)
int FirstMinute(long t)
{
   int lo = 0, hi = g_m1n - 1, ans = -1;
   while(lo <= hi) { int mid = (lo + hi) / 2; if((long)g_m1[mid].time >= t) { ans = mid; hi = mid - 1; } else lo = mid + 1; }
   return ans;
}

//==================== REAL VOLUME (the POC is weighed by it, like the site) ====================
// crypto: Binance volume (needs the two Binance addresses in Tools > Options > Expert Advisors > Allow WebRequest)
// everything else: the tick count of each candle
string g_binSym = "";     // crypto: the Binance market (BTCUSDT ...)
string g_yahooSym = "";   // indices, gold, oil, forex: the CME futures on Yahoo (ES=F, NQ=F, GC=F, 6E=F ...)
struct VolBook { long t[]; double v[]; long last; long failAt; bool warned; };
VolBook g_vb[];                 // three per market (M5, M15, M1)
int     g_cur = 0;              // the market being looked at now
string  g_sym = "";             // its MT5 symbol
int     g_digits = 5;
int VBI(int slot) { return g_cur * 3 + slot; }
string g_mSym[]; string g_mName[]; double g_mLots[]; string g_mBin[]; string g_mYahoo[];
int g_nMarkets = 0;
void SelectMarket(int m)
{
   g_cur = m;
   g_sym = g_mSym[m];
   g_name = g_mName[m];
   g_myLots = g_mLots[m];
   g_binSym = g_mBin[m];
   g_yahooSym = g_mYahoo[m];
   g_digits = (int)SymbolInfoInteger(g_sym, SYMBOL_DIGITS);
}

string BinanceSymbolOf(string sym)
{
   string base[] = {"BTC","ETH","LTC","BCH","XRP","SOL","DOGE","ADA","BNB","LINK","DOT","AVAX"};
   string u = sym;
   StringToUpper(u);
   for(int i = 0; i < ArraySize(base); i++)
      if(StringFind(u, base[i]) == 0 && StringFind(u, "USD", StringLen(base[i])) == StringLen(base[i])) return base[i] + "USDT";
   return "";
}

// the CME futures that carry the real volume of this market ("" = none known)
string YahooSymbolOf(string name, string sym)
{
   string key = name + "|" + sym;
   StringToUpper(key);
   string k[] = {"US 500","SP 500","US500","US TECH 100","USTEC","NAS100","WALL STREET","US30","XAUUSD","GOLD","XAGUSD","SILVER","BRENT","US OIL","WTI","XTIUSD","EUR/USD","EURUSD","GBP/USD","GBPUSD","AUD/USD","AUDUSD","NZD/USD","NZDUSD","USD/JPY","USDJPY","USD/CHF","USDCHF","USD/CAD","USDCAD"};
   string y[] = {"ES=F","ES=F","ES=F","NQ=F","NQ=F","NQ=F","YM=F","YM=F","GC=F","GC=F","SI=F","SI=F","BZ=F","CL=F","CL=F","CL=F","6E=F","6E=F","6B=F","6B=F","6A=F","6A=F","6N=F","6N=F","6J=F","6J=F","6S=F","6S=F","6C=F","6C=F"};
   for(int i = 0; i < ArraySize(k); i++)
      if(StringFind(key, k[i]) >= 0) return y[i];
   return "";
}

// Yahoo futures candles (5 or 15 minutes, GMT). Needs https://query1.finance.yahoo.com and https://query2.finance.yahoo.com in Allow WebRequest.
bool LoadYahoo(int slot, ENUM_TIMEFRAMES tf)
{
   string iv  = tf == PERIOD_M1 ? "1m" : (tf == PERIOD_M5 ? "5m" : "15m");
   string rng = tf == PERIOD_M1 ? "5d" : (tf == PERIOD_M5 ? "5d" : "1mo");
   string hosts[2] = {"https://query1.finance.yahoo.com", "https://query2.finance.yahoo.com"};
   string kT = "\"timestamp\":[";
   string kV = "\"volume\":[";
   for(int h = 0; h < 2; h++)
   {
      string url = hosts[h] + "/v8/finance/chart/" + g_yahooSym + "?interval=" + iv + "&range=" + rng;
      StringReplace(url, "=F", "%3DF");
      char post[], res[];
      string rh;
      ResetLastError();
      int code = WebRequest("GET", url, "User-Agent: Mozilla/5.0\r\n", 5000, post, res, rh);
      if(code != 200) continue;
      string body = CharArrayToString(res, 0, WHOLE_ARRAY, CP_UTF8);
      int ts = StringFind(body, kT);
      if(ts < 0) continue;
      int vs = StringFind(body, kV, ts);
      if(vs < 0) continue;
      ts += StringLen(kT); vs += StringLen(kV);
      int te = StringFind(body, "]", ts);
      int ve = StringFind(body, "]", vs);
      if(te < 0 || ve < 0) continue;
      string tsx[], vsx[];
      int nt = StringSplit(StringSubstr(body, ts, te - ts), ',', tsx);
      int nv = StringSplit(StringSubstr(body, vs, ve - vs), ',', vsx);
      int n = MathMin(nt, nv);
      if(n < 50) continue;
      ArrayResize(g_vb[VBI(slot)].t, n); ArrayResize(g_vb[VBI(slot)].v, n);
      for(int i = 0; i < n; i++)
      {
         g_vb[VBI(slot)].t[i] = StringToInteger(tsx[i]);
         g_vb[VBI(slot)].v[i] = (StringFind(vsx[i], "null") >= 0) ? 0.0 : StringToDouble(vsx[i]);   // a candle with no volume = 0
      }
      return true;
   }
   return false;
}

string g_binWhy = "";   // why the last Binance try failed (shown in the Experts tab)
bool LoadBinance(int slot, ENUM_TIMEFRAMES tf)
{
   string iv = tf == PERIOD_M1 ? "1m" : (tf == PERIOD_M5 ? "5m" : "15m");
   string hosts[2] = {"https://data-api.binance.vision", "https://api.binance.com"};
   for(int h = 0; h < 2; h++)
   {
      string url = hosts[h] + "/api/v3/klines?symbol=" + g_binSym + "&interval=" + iv + "&limit=1000";
      char post[], res[];
      string rh;
      ResetLastError();
      int code = WebRequest("GET", url, "", 6000, post, res, rh);
      if(code != 200) { g_binWhy = hosts[h] + " answered " + IntegerToString(code) + " (MT5 error " + IntegerToString(GetLastError()) + ")"; continue; }
      string body = CharArrayToString(res, 0, WHOLE_ARRAY, CP_UTF8);
      long tt[]; double vv[];
      ArrayResize(tt, 0); ArrayResize(vv, 0);
      int pos = 1, n = 0;
      while(true)
      {
         int a = StringFind(body, "[", pos);
         if(a < 0) break;
         int b = StringFind(body, "]", a);
         if(b < 0) break;
         string row = StringSubstr(body, a + 1, b - a - 1);
         pos = b + 1;
         string f[];
         if(StringSplit(row, ',', f) < 6) continue;
         StringReplace(f[5], "\"", "");
         ArrayResize(tt, n + 1); ArrayResize(vv, n + 1);
         tt[n] = (long)(StringToInteger(f[0]) / 1000);
         vv[n] = StringToDouble(f[5]);
         n++;
      }
      if(n < 50) continue;
      ArrayResize(g_vb[VBI(slot)].t, n); ArrayResize(g_vb[VBI(slot)].v, n);
      for(int i = 0; i < n; i++) { g_vb[VBI(slot)].t[i] = tt[i]; g_vb[VBI(slot)].v[i] = vv[i]; }
      return true;
   }
   return false;
}

// refresh the Binance candles when they are older than 30 s (a failed try waits 60 s)
void RefreshVolume(int slot, ENUM_TIMEFRAMES tf)
{
   if(!UseRealVolume || (g_binSym == "" && g_yahooSym == "")) return;
   long now = (long)TimeLocal();
   long every = g_binSym != "" ? 30 : 60;
   if(now - g_vb[VBI(slot)].last < every || now - g_vb[VBI(slot)].failAt < 60) return;
   bool ok = g_binSym != "" ? LoadBinance(slot, tf) : LoadYahoo(slot, tf);
   if(ok) { g_vb[VBI(slot)].last = now; g_vb[VBI(slot)].warned = false; }
   else
   {
      g_vb[VBI(slot)].failAt = now;
      if(!g_vb[VBI(slot)].warned)
      {
         g_vb[VBI(slot)].warned = true;
         if(g_binSym != "") Print("Binance volume not reachable. Add https://data-api.binance.vision and https://api.binance.com in Tools > Options > Expert Advisors > Allow WebRequest. Using the tick count meanwhile. Reason: " + g_binWhy);
         else Print("Futures volume not reachable. Add https://query1.finance.yahoo.com and https://query2.finance.yahoo.com in Tools > Options > Expert Advisors > Allow WebRequest. Using the tick count meanwhile.");
      }
   }
}

// the volume of one candle (server time in, Binance is on GMT)
double VolumeOf(int slot, long serverTime, long tickVol)
{
   int n = ArraySize(g_vb[VBI(slot)].t);
   if(UseRealVolume && (g_binSym != "" || g_yahooSym != "") && n > 0)
   {
      long gmt = serverTime - ServerOffsetSeconds();
      int lo = 0, hi = n - 1;
      while(lo <= hi)
      {
         int mid = (lo + hi) / 2;
         if(g_vb[VBI(slot)].t[mid] == gmt) return g_vb[VBI(slot)].v[mid];
         if(g_vb[VBI(slot)].t[mid] < gmt) lo = mid + 1; else hi = mid - 1;
      }
      return 0.0;   // the feed is loaded but has no candle here: never mix real volume with tick counts
   }
   return (double)tickVol;
}


//==================== NEWS PAUSE (MT5 economic calendar, same rule as the site) ====================
bool g_newsWarned = false;
long g_newsAt = 0;
string g_newsCur[];            // currencies of the market being looked at

void NewsCurrenciesOf(string name, string sym)
{
   ArrayResize(g_newsCur, 0);
   string key = name + "|" + sym;
   StringToUpper(key);
   string us[] = {"US 500","SP 500","SP500","US TECH","USTEC","NAS","ND100","WALL STREET","US30","DOW","US SP"};
   for(int i = 0; i < ArraySize(us); i++)
      if(StringFind(key, us[i]) >= 0) { ArrayResize(g_newsCur, 1); g_newsCur[0] = "USD"; return; }
   if(g_binSym != "") { ArrayResize(g_newsCur, 1); g_newsCur[0] = "USD"; return; }
   string b = SymbolInfoString(sym, SYMBOL_CURRENCY_BASE);
   string q = SymbolInfoString(sym, SYMBOL_CURRENCY_PROFIT);
   if(StringLen(b) == 3 && StringLen(q) == 3)
   {
      if(b != "XAU" && b != "XAG" && b != "XPT" && b != "XPD") { int k = ArraySize(g_newsCur); ArrayResize(g_newsCur, k + 1); g_newsCur[k] = b; }
      if(q != b) { int k = ArraySize(g_newsCur); ArrayResize(g_newsCur, k + 1); g_newsCur[k] = q; }
   }
}

// true when a high-impact event of one of the market's currencies is within [-NewsAfterMin, +NewsBeforeMin] of now
bool NewsBlocks(string &why)
{
   if(!UseNewsPause) return false;
   NewsCurrenciesOf(g_name, g_sym);
   if(ArraySize(g_newsCur) == 0) return false;
   datetime nowS = TimeTradeServer();
   datetime from = nowS - NewsAfterMin * 60;
   datetime to   = nowS + NewsBeforeMin * 60;
   for(int c = 0; c < ArraySize(g_newsCur); c++)
   {
      MqlCalendarValue vals[];
      ResetLastError();
      int n = CalendarValueHistory(vals, from, to, NULL, g_newsCur[c]);
      if(n < 0)
      {
         if(!g_newsWarned) { g_newsWarned = true; Print("News calendar not available (error ", GetLastError(), "): news pause is off until it works."); }
         continue;
      }
      for(int i = 0; i < n; i++)
      {
         MqlCalendarEvent ev;
         if(!CalendarEventById(vals[i].event_id, ev)) continue;
         if(ev.importance != CALENDAR_IMPORTANCE_HIGH) continue;
         why = g_newsCur[c] + " " + ev.name + " at " + TimeToString(vals[i].time, TIME_DATE | TIME_MINUTES);
         return true;
      }
   }
   return false;
}

//--- the touch of the entry (1-minute candles since the entry level was set) ---
// returns 1 = touched (touchTime set), -1 = price went past the stop first, 0 = not yet
int EntryTouch(SmcResult &r, long now, long &touchTime)
{
   MqlRates m1[];
   ArraySetAsSeries(m1, false);
   int g = CopyRates(g_sym, PERIOD_M1, (datetime)r.refFromTime, (datetime)now, m1);
   if(g <= 0) return 0;
   for(int i = 0; i < g; i++)
   {
      if((long)m1[i].time < r.refFromTime) continue;
      bool sell = !r.isBuy;
      if(sell ? m1[i].high >= r.stopLoss : m1[i].low <= r.stopLoss) return -1;
      if(sell ? m1[i].high >= r.entry : m1[i].low <= r.entry) { touchTime = (long)m1[i].time; return 1; }
   }
   return 0;
}

//--- trading ----------------------------------------------------------
void OpenTrade(string id, bool buy)
{
   if(OurPositions() >= MaxOpen) { Print("Not opened: ", MaxOpen, " trades already open"); return; }
   string sym = g_sym;
   if(!SymbolSelect(sym, true)) { Print("Symbol not found: ", sym); return; }
   // netting account: only one position per market, a second signal would merge into it or close it, so skip it
   if(AccountInfoInteger(ACCOUNT_MARGIN_MODE) != ACCOUNT_MARGIN_MODE_RETAIL_HEDGING && PositionSelect(sym)) { Print("Netting account: already in a ", sym, " trade, new signal skipped."); return; }
   double step = SymbolInfoDouble(sym, SYMBOL_VOLUME_STEP);
   double vol  = MathFloor(g_myLots / step + 1e-9) * step;
   vol = MathMax(vol, SymbolInfoDouble(sym, SYMBOL_VOLUME_MIN));
   int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
   bool ok;
   string tag = SeenKey(id);
   if(buy)
   {
      double px = SymbolInfoDouble(sym, SYMBOL_ASK);
      double sl = NormalizeDouble(px * (1.0 - StopPercent / 100.0), digits);
      ok = trade.Buy(vol, sym, 0, sl, 0, tag);
      if(!ok && trade.ResultRetcode() == TRADE_RETCODE_INVALID_FILL) { trade.SetTypeFilling(ORDER_FILLING_IOC); ok = trade.Buy(vol, sym, 0, sl, 0, tag); }
   }
   else
   {
      double px = SymbolInfoDouble(sym, SYMBOL_BID);
      double sl = NormalizeDouble(px * (1.0 + StopPercent / 100.0), digits);
      ok = trade.Sell(vol, sym, 0, sl, 0, tag);
      if(!ok && trade.ResultRetcode() == TRADE_RETCODE_INVALID_FILL) { trade.SetTypeFilling(ORDER_FILLING_IOC); ok = trade.Sell(vol, sym, 0, sl, 0, tag); }
   }
   if(ok) Print("OPENED ", buy ? "BUY " : "SELL ", sym, " ", DoubleToString(vol, 2), " lots for ", id);
   else   Print("Could not open ", buy ? "BUY " : "SELL ", sym, ": ", trade.ResultRetcodeDescription());
}

//--- the ladder: lock exactly at the level reached ---------------------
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
      double movePct = (buy ? (cur - open) : (open - cur)) / open * 100.0;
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

//--- the signal history file: MQL5\\Files in the common folder, EpmSignals.csv (opens in Excel) ---
//--- top-down: who is in control on a higher chart (4h and 1h). +1 = buyers, -1 = sellers, 0 = not clear.
//    Buyers take control when a candle CLOSES above the last confirmed swing high, sellers when one CLOSES below the last swing low.
int HtfControl(string sym, ENUM_TIMEFRAMES htf)
{
   MqlRates h[];
   ArraySetAsSeries(h, false);
   int n = CopyRates(sym, htf, 1, 200, h);           // closed candles only, oldest first
   if(n < 40) return 0;
   const int SIDE = 3;
   int who = 0;
   for(int k = SIDE * 2; k < n; k++)
   {
      int hi = -1, lo = -1;
      for(int i = k - 1 - SIDE; i >= SIDE; i--)           // the latest swing high / low that was already confirmed before candle k
      {
         bool isHigh = true, isLow = true;
         for(int j = 1; j <= SIDE; j++)
         {
            if(!(h[i - j].high < h[i].high && h[i + j].high <= h[i].high)) isHigh = false;
            if(!(h[i - j].low  > h[i].low  && h[i + j].low  >= h[i].low))  isLow  = false;
         }
         if(isHigh && hi < 0) hi = i;
         if(isLow  && lo < 0) lo = i;
         if(hi >= 0 && lo >= 0) break;
      }
      if(hi >= 0 && h[k].close > h[hi].high) who = 1;
      else if(lo >= 0 && h[k].close < h[lo].low) who = -1;
   }
   return who;
}

//--- a rejection wick in the last 3 closed candles: +1 = a long lower wick that swept a low (bullish), -1 = a long upper wick that swept a high (bearish)
int WickRejection(string sym, ENUM_TIMEFRAMES tf)
{
   MqlRates h[];
   ArraySetAsSeries(h, false);
   int n = CopyRates(sym, tf, 1, 16, h);                    // closed candles, oldest first
   if(n < 14) return 0;
   int res = 0;
   for(int k = n - 3; k < n; k++)
   {
      double range = h[k].high - h[k].low;
      if(range <= 0) continue;
      double body  = MathAbs(h[k].close - h[k].open);
      double upper = h[k].high - MathMax(h[k].open, h[k].close);
      double lower = MathMin(h[k].open, h[k].close) - h[k].low;
      double hh = h[k - 10].high, ll = h[k - 10].low;
      for(int q = k - 10; q < k; q++) { if(h[q].high > hh) hh = h[q].high; if(h[q].low < ll) ll = h[q].low; }
      if(upper >= 0.5 * range && upper >= 2.0 * body && h[k].high > hh) res = -1;   // swept the highs and was rejected
      if(lower >= 0.5 * range && lower >= 2.0 * body && h[k].low  < ll) res = 1;    // swept the lows and was rejected
   }
   return res;
}

//--- premium / discount: is the entry in the right half of the last 60 closed candles' range? (BUY: lower half, SELL: upper half)
bool PremDiscOk(string sym, ENUM_TIMEFRAMES tf, double entry, bool isBuy)
{
   MqlRates h[];
   ArraySetAsSeries(h, false);
   int n = CopyRates(sym, tf, 1, 60, h);
   if(n < 30) return true;                                   // not enough candles: do not block
   double hi = h[0].high, lo = h[0].low;
   for(int k = 1; k < n; k++) { if(h[k].high > hi) hi = h[k].high; if(h[k].low < lo) lo = h[k].low; }
   double mid = (hi + lo) / 2.0;
   return isBuy ? (entry <= mid) : (entry >= mid);
}

//--- displacement: one of the last 15 closed candles is a strong candle in the signal's direction (body 1.5x the usual body, body 60% of the candle)
bool DisplacementOk(string sym, ENUM_TIMEFRAMES tf, bool isBuy)
{
   MqlRates h[];
   ArraySetAsSeries(h, false);
   int n = CopyRates(sym, tf, 1, 40, h);
   if(n < 30) return true;
   for(int k = n - 15; k < n; k++)
   {
      double avg = 0;
      for(int q = k - 14; q < k; q++) avg += MathAbs(h[q].close - h[q].open);
      avg /= 14.0;
      double body = h[k].close - h[k].open, range = h[k].high - h[k].low;
      if(range <= 0 || avg <= 0) continue;
      if((isBuy ? body : -body) >= 1.5 * avg && MathAbs(body) >= 0.6 * range) return true;
   }
   return false;
}

//--- break and hold: after the candle that broke the structure, the next 3 closed candles must not close back over the broken level
bool BreakHoldOk(string sym, ENUM_TIMEFRAMES tf, bool isBuy, double level, long breakTime)
{
   if(breakTime <= 0 || level <= 0) return true;
   MqlRates h[];
   ArraySetAsSeries(h, false);
   int n = CopyRates(sym, tf, 1, 300, h);
   if(n < 10) return true;
   int idx = -1;
   for(int k = 0; k < n; k++) if((long)h[k].time == breakTime) { idx = k; break; }
   if(idx < 0) return true;                                   // the break is too old to check: do not block
   for(int k = idx + 1; k <= idx + 3 && k < n; k++)
   {
      if(isBuy && h[k].close < level) return false;           // closed back under the broken high: the break failed
      if(!isBuy && h[k].close > level) return false;          // closed back over the broken low: the break failed
   }
   return true;
}

//--- zone rejection: price must not close through the zone, and the candle that touched the entry must turn away (colour or a wick)
bool ZoneRejectOk(string sym, ENUM_TIMEFRAMES tf, bool isBuy, double entry, double zoneTop, double zoneBottom)
{
   MqlRates h[];
   ArraySetAsSeries(h, false);
   int n = CopyRates(sym, tf, 1, 3, h);
   if(n < 3) return true;
   for(int k = 0; k < n; k++)
   {
      if(isBuy && zoneBottom > 0 && h[k].close < zoneBottom) return false;     // closed under the demand zone: the zone is dead
      if(!isBuy && zoneTop > 0 && h[k].close > zoneTop) return false;          // closed over the supply zone: the zone is dead
   }
   for(int k = n - 1; k >= 0; k--)
   {
      bool touched = isBuy ? (h[k].low <= entry) : (h[k].high >= entry);
      if(!touched) continue;
      double range = h[k].high - h[k].low;
      if(range <= 0) return true;
      double lower = MathMin(h[k].open, h[k].close) - h[k].low;
      double upper = h[k].high - MathMax(h[k].open, h[k].close);
      if(isBuy) return (h[k].close > h[k].open || lower >= 0.4 * range);
      return (h[k].close < h[k].open || upper >= 0.4 * range);
   }
   return true;                                                // the touch is in the candle still forming: do not block
}

//--- room to the target: from the price now, the target must be at least as far as the stop, and price must not have run half the way already
bool RoomOk(string sym, bool isBuy, double entry, double stop, double target)
{
   double px = isBuy ? SymbolInfoDouble(sym, SYMBOL_ASK) : SymbolInfoDouble(sym, SYMBOL_BID);
   if(px <= 0) return true;
   double remaining = isBuy ? (target - px) : (px - target);
   double risk      = isBuy ? (px - stop)   : (stop - px);
   double whole     = MathAbs(target - entry);
   if(whole <= 0) return true;
   double ran = isBuy ? (px - entry) : (entry - px);
   if(remaining <= 0 || risk <= 0) return false;
   if(remaining < risk) return false;
   if(ran > 0.5 * whole) return false;
   return true;
}

//--- the signal result tracker: follows every signal on 1-minute candles and writes its outcome to EpmSignalResults.csv ---
struct Trk
{
   string name, sym, tf;
   bool   buy;
   double entry, stop, target;
   int    digits;
   long   start;        // the touch (server time)
   long   scanned;      // last 1-minute candle already read
   double maxFav;       // best move in your favour, % of the entry
   double lockPct;      // profit locked by the ladder, % (0 = none yet)
   bool   fixedDone;  string fixedRes;  long fixedAt;
   bool   ladDone;    double ladRes;    long ladAt;
   string shadow;       // "" = a sent signal; otherwise the reason it was skipped (followed quietly)
   string id;           // the signal's id on your site (set only when it was posted to the client mailbox: then its results are announced too)
   double sentLock;     // the ladder step already announced
   bool   sentTp, sentEnd;   // take profit / stop already announced
};
Trk g_trk[];

//--- the signals still being followed are kept in a file, so a restart (new inputs, recompiling, a new template, MT5 closing) does not lose them ---
string PendFile() { return "EpmPending_" + _Symbol + (StudyMarkets ? "_study" : "") + (WatchAllMarkets ? "_all" : "") + ".txt"; }

void PendingSave()
{
   if(ArraySize(g_trk) == 0) { if(FileIsExist(PendFile(), FILE_COMMON)) FileDelete(PendFile(), FILE_COMMON); return; }
   int h = FileOpen(PendFile(), FILE_WRITE | FILE_TXT | FILE_ANSI | FILE_COMMON);
   if(h == INVALID_HANDLE) return;
   for(int i = 0; i < ArraySize(g_trk); i++)
      FileWriteString(h, g_trk[i].name + "|" + g_trk[i].sym + "|" + g_trk[i].tf + "|" + (g_trk[i].buy ? "1" : "0") + "|" + DoubleToString(g_trk[i].entry, 8) + "|" + DoubleToString(g_trk[i].stop, 8) + "|" +
                       DoubleToString(g_trk[i].target, 8) + "|" + IntegerToString(g_trk[i].digits) + "|" + IntegerToString(g_trk[i].start) + "|" + IntegerToString(g_trk[i].scanned) + "|" +
                       DoubleToString(g_trk[i].maxFav, 8) + "|" + DoubleToString(g_trk[i].lockPct, 8) + "|" + (g_trk[i].fixedDone ? "1" : "0") + "|" + g_trk[i].fixedRes + "|" + IntegerToString(g_trk[i].fixedAt) + "|" +
                       (g_trk[i].ladDone ? "1" : "0") + "|" + DoubleToString(g_trk[i].ladRes, 8) + "|" + IntegerToString(g_trk[i].ladAt) + "|" + g_trk[i].shadow + "|" + g_trk[i].id + "\r\n");
   FileClose(h);
}

void PendingLoad()
{
   if(!FileIsExist(PendFile(), FILE_COMMON)) return;
   int h = FileOpen(PendFile(), FILE_READ | FILE_TXT | FILE_ANSI | FILE_COMMON | FILE_SHARE_READ | FILE_SHARE_WRITE);
   if(h == INVALID_HANDLE) return;
   string lines[];
   int n = 0;
   while(!FileIsEnding(h))
   {
      string s = FileReadString(h);
      if(StringLen(s) < 20) continue;
      ArrayResize(lines, n + 1);
      lines[n++] = s;
   }
   FileClose(h);
   FileDelete(PendFile(), FILE_COMMON);                      // taken over: a second copy on this chart starts clean
   int got = 0;
   for(int i = 0; i < n; i++)
   {
      string p[];
      if(StringSplit(lines[i], '|', p) < 18) continue;
      int k = ArraySize(g_trk);
      ArrayResize(g_trk, k + 1);
      g_trk[k].name = p[0]; g_trk[k].sym = p[1]; g_trk[k].tf = p[2]; g_trk[k].buy = (p[3] == "1");
      g_trk[k].entry = StringToDouble(p[4]); g_trk[k].stop = StringToDouble(p[5]); g_trk[k].target = StringToDouble(p[6]);
      g_trk[k].digits = (int)StringToInteger(p[7]); g_trk[k].start = StringToInteger(p[8]); g_trk[k].scanned = StringToInteger(p[9]);
      g_trk[k].maxFav = StringToDouble(p[10]); g_trk[k].lockPct = StringToDouble(p[11]);
      g_trk[k].fixedDone = (p[12] == "1"); g_trk[k].fixedRes = p[13]; g_trk[k].fixedAt = StringToInteger(p[14]);
      g_trk[k].ladDone = (p[15] == "1"); g_trk[k].ladRes = StringToDouble(p[16]); g_trk[k].ladAt = StringToInteger(p[17]);
      string sh = (ArraySize(p) > 18) ? p[18] : "";
      StringTrimRight(sh);
      g_trk[k].shadow = sh;
      g_trk[k].id = (ArraySize(p) > 19) ? p[19] : "";
      StringTrimRight(g_trk[k].id);
      g_trk[k].sentLock = 0; g_trk[k].sentTp = false; g_trk[k].sentEnd = false;     // after a restart the site is told again; it announces each result only once
      SymbolSelect(g_trk[k].sym, true);
      got++;
   }
   PendingSave();
   if(got > 0) Print("Result tracker: ", got, " signal(s) still being followed were restored after the restart.");
}

double LadderLevelFor(double fav)
{
   double lv = 0;
   int n = ArraySize(g_levels);
   for(int k = 0; k < n; k++) if(fav >= g_levels[k] - 1e-9) lv = g_levels[k];
   if(n >= 2 && fav >= g_levels[n - 1] - 1e-9)
   {
      double st = g_levels[n - 1] - g_levels[n - 2];
      if(st > 0) lv = g_levels[n - 1] + MathFloor((fav - g_levels[n - 1]) / st + 1e-9) * st;
   }
   return lv;
}

void TrackAdd(string tfName, bool buy, double entry, double stop, double target, long start, string shadow = "")
{
   int k = ArraySize(g_trk);
   ArrayResize(g_trk, k + 1);
   g_trk[k].name = g_name; g_trk[k].sym = g_sym; g_trk[k].tf = tfName; g_trk[k].buy = buy;
   g_trk[k].entry = entry; g_trk[k].stop = stop; g_trk[k].target = target; g_trk[k].digits = g_digits;
   g_trk[k].start = start; g_trk[k].scanned = start - 60;
   g_trk[k].maxFav = 0; g_trk[k].lockPct = 0;
   g_trk[k].fixedDone = false; g_trk[k].fixedRes = ""; g_trk[k].fixedAt = 0;
   g_trk[k].ladDone = false; g_trk[k].ladRes = 0; g_trk[k].ladAt = 0;
   g_trk[k].shadow = shadow;
   g_trk[k].id = ""; g_trk[k].sentLock = 0; g_trk[k].sentTp = false; g_trk[k].sentEnd = false;
   PendingSave();
}

void TrackWrite(int i, bool unsettled)
{
   bool sh = g_trk[i].shadow != "";
   int h = FileOpen(sh ? "EpmShadowResults.csv" : "EpmSignalResults.csv", FILE_READ | FILE_WRITE | FILE_CSV | FILE_ANSI | FILE_COMMON | FILE_SHARE_READ | FILE_SHARE_WRITE, ',');
   if(h == INVALID_HANDLE) return;
   if(FileSize(h) == 0)
   {
      if(sh) FileWrite(h, "signal_time_gmt", "market", "symbol", "timeframe", "side", "entry", "stop", "target", "result_vs_signal_levels", "minutes_to_result", "ladder_result_pct", "ladder_minutes", "best_move_pct", "would_be_skipped_because");
      else   FileWrite(h, "signal_time_gmt", "market", "symbol", "timeframe", "side", "entry", "stop", "target", "result_vs_signal_levels", "minutes_to_result", "ladder_result_pct", "ladder_minutes", "best_move_pct");
   }
   FileSeek(h, 0, SEEK_END);
   long off = (long)MathRound(((double)TimeGMT() - (double)TimeCurrent()) / 900.0) * 900;
   string fr = g_trk[i].fixedDone ? g_trk[i].fixedRes : (unsettled ? "unsettled after 2 days" : "running");
   FileWrite(h, TimeToString((datetime)(g_trk[i].start - off), TIME_DATE | TIME_MINUTES), g_trk[i].name, g_trk[i].sym, g_trk[i].tf, g_trk[i].buy ? "BUY" : "SELL",
             DoubleToString(g_trk[i].entry, g_trk[i].digits), DoubleToString(g_trk[i].stop, g_trk[i].digits), DoubleToString(g_trk[i].target, g_trk[i].digits),
             fr, g_trk[i].fixedDone ? IntegerToString((int)((g_trk[i].fixedAt - g_trk[i].start) / 60)) : "",
             g_trk[i].ladDone ? DoubleToString(g_trk[i].ladRes, 2) : DoubleToString(g_trk[i].lockPct, 2) + " (so far)",
             g_trk[i].ladDone ? IntegerToString((int)((g_trk[i].ladAt - g_trk[i].start) / 60)) : "",
             DoubleToString(g_trk[i].maxFav, 2), g_trk[i].shadow);
   FileClose(h);
}

//--- results of a signal go to your site (and from there to Telegram / WhatsApp with a chart picture) ---
long GmtOffset() { return (long)MathRound(((double)TimeGMT() - (double)TimeCurrent()) / 900.0) * 900; }   // gmt = server + offset

// the last candles as [[gmt time, open, high, low, close], ...] for the chart picture (oldest first)
string CandlesJson(string sym, ENUM_TIMEFRAMES per, datetime from, int maxBars, int digits)
{
   MqlRates rt[];
   int n = (from > 0) ? CopyRates(sym, per, from, TimeCurrent(), rt) : CopyRates(sym, per, 0, maxBars, rt);
   if(n <= 0) return "[]";
   long off = GmtOffset();
   int first = MathMax(0, n - maxBars);
   string o = "[";
   for(int b = first; b < n; b++)
      o += (b > first ? "," : "") + "[" + IntegerToString((long)rt[b].time + off) + "," + DoubleToString(rt[b].open, digits) + "," + DoubleToString(rt[b].high, digits) + "," + DoubleToString(rt[b].low, digits) + "," + DoubleToString(rt[b].close, digits) + "]";
   return o + "]";
}

ENUM_TIMEFRAMES PeriodOfSecs(int secs)
{
   switch(secs) { case 60: return PERIOD_M1; case 300: return PERIOD_M5; case 900: return PERIOD_M15; case 1800: return PERIOD_M30; case 3600: return PERIOD_H1; case 14400: return PERIOD_H4; }
   return PERIOD_M15;
}

// kind: STOP, LOCKED (closed in profit by the ladder), LADDER (a new step reached), TARGET. true = the site answered
uint g_noteBlock = 0;                                                       // after a failed post the site is left alone for a minute (the robot is not held up)

bool PostResult(int i, string kind, double pct, long at)
{
   long off = GmtOffset();
   string body = "{\"action\":\"result\",\"id\":\"" + JsonText(g_trk[i].id) + "\",\"kind\":\"" + kind + "\",\"pct\":" + DoubleToString(pct, 2) +
                 ",\"time\":" + IntegerToString(at + off) + ",\"signalTime\":" + IntegerToString(g_trk[i].start + off) +
                 ",\"candles\":" + CandlesJson(g_trk[i].sym, PERIOD_M5, (datetime)(g_trk[i].start - 45 * 300), 100, g_trk[i].digits) + "}";
   char post[], res[];
   string rh;
   int n = StringToCharArray(body, post, 0, WHOLE_ARRAY, CP_UTF8);
   ArrayResize(post, n - 1);
   ResetLastError();
   int http = WebRequest("POST", SiteUrl + "/api/client-signals", "Content-Type: application/json\r\nAuthorization: Bearer " + SignalsKey + "\r\n", 8000, post, res, rh);
   if(http == 200) { Print("Result sent: ", g_trk[i].name, " ", kind, " ", DoubleToString(pct, 2), "%"); return true; }
   Print("Result NOT sent (", g_trk[i].name, " ", kind, "): the site answered ", http, " (MT5 error ", GetLastError(), "). Will try again.");
   if(http != 400) g_noteBlock = GetTickCount() + 60000;
   return http == 400;                                                      // a refused result will not get better by trying again
}

// tells the site what happened to one signal; at most `budget` posts per call so the robot is never held up for long. true = nothing left to tell
bool NotifyResults(int i, int &budget)
{
   if(!ClientFeed || SignalsKey == "" || g_trk[i].shadow != "" || g_trk[i].id == "") return true;
   if(g_noteBlock != 0 && GetTickCount() < g_noteBlock) return false;
   if(g_trk[i].fixedDone && g_trk[i].fixedRes == "TARGET hit" && !g_trk[i].sentTp && budget > 0)
   {
      budget--;
      if(PostResult(i, "TARGET", 0, g_trk[i].fixedAt)) g_trk[i].sentTp = true;
   }
   if(g_trk[i].ladDone)
   {
      if(!g_trk[i].sentEnd && budget > 0)
      {
         budget--;
         if(PostResult(i, g_trk[i].ladRes > 0 ? "LOCKED" : "STOP", g_trk[i].ladRes, g_trk[i].ladAt)) g_trk[i].sentEnd = true;
      }
   }
   else if(g_trk[i].lockPct > g_trk[i].sentLock + 1e-9 && budget > 0)
   {
      budget--;
      double lv = g_trk[i].lockPct;
      if(PostResult(i, "LADDER", lv, (long)TimeCurrent())) g_trk[i].sentLock = lv;
   }
   bool tpDone = !(g_trk[i].fixedDone && g_trk[i].fixedRes == "TARGET hit") || g_trk[i].sentTp;
   bool endDone = !g_trk[i].ladDone || g_trk[i].sentEnd;
   return tpDone && endDone;
}

void TrackUpdate()
{
   int budget = 3;
   bool dirty = false;                                      // something changed: save the list
   for(int i = ArraySize(g_trk) - 1; i >= 0; i--)
   {
      bool wasF = g_trk[i].fixedDone, wasL = g_trk[i].ladDone;
      double wasLock = g_trk[i].lockPct;
      MqlRates rt[];
      int n = CopyRates(g_trk[i].sym, PERIOD_M1, (datetime)(g_trk[i].scanned + 60), TimeCurrent(), rt);
      for(int b = 0; b < n; b++)
      {
         if((long)rt[b].time < g_trk[i].start - 59) continue;     // only candles from the touch on
         g_trk[i].scanned = (long)rt[b].time;
         double e = g_trk[i].entry;
         double fav = g_trk[i].buy ? (rt[b].high - e) / e * 100.0 : (e - rt[b].low) / e * 100.0;      // best of this candle, %
         double adv = g_trk[i].buy ? (e - rt[b].low) / e * 100.0 : (rt[b].high - e) / e * 100.0;      // worst of this candle, %
         // against the signal's own stop and target (stop wins if both are inside one candle)
         if(!g_trk[i].fixedDone)
         {
            bool hitS = g_trk[i].buy ? rt[b].low <= g_trk[i].stop : rt[b].high >= g_trk[i].stop;
            bool hitT = g_trk[i].buy ? rt[b].high >= g_trk[i].target : rt[b].low <= g_trk[i].target;
            if(hitS)      { g_trk[i].fixedDone = true; g_trk[i].fixedRes = "STOP hit";   g_trk[i].fixedAt = (long)rt[b].time; }
            else if(hitT) { g_trk[i].fixedDone = true; g_trk[i].fixedRes = "TARGET hit"; g_trk[i].fixedAt = (long)rt[b].time; }
         }
         // what EpmTradingBot's ladder would have made: first stop StopPercent against you, then the steps
         if(!g_trk[i].ladDone)
         {
            double curStop = g_trk[i].lockPct > 0 ? g_trk[i].lockPct : -StopPercent;      // in % of the entry
            if(-adv <= curStop + 1e-9) { g_trk[i].ladDone = true; g_trk[i].ladRes = curStop; g_trk[i].ladAt = (long)rt[b].time; }
            else
            {
               if(fav > g_trk[i].maxFav) g_trk[i].maxFav = fav;
               g_trk[i].lockPct = LadderLevelFor(g_trk[i].maxFav);
            }
         }
         if(g_trk[i].fixedDone && g_trk[i].ladDone) break;
      }
      if(wasF != g_trk[i].fixedDone || wasL != g_trk[i].ladDone || wasLock != g_trk[i].lockPct) dirty = true;
      bool toldAll = NotifyResults(i, budget);
      bool both = g_trk[i].fixedDone && g_trk[i].ladDone;
      bool old  = ((long)TimeCurrent() - g_trk[i].start) > 2 * 86400;
      if((both && toldAll) || old)
      {
         TrackWrite(i, old && !both);
         for(int k = i; k < ArraySize(g_trk) - 1; k++) g_trk[k] = g_trk[k + 1];
         ArrayResize(g_trk, ArraySize(g_trk) - 1);
         dirty = true;
      }
   }
   if(dirty) PendingSave();
}

//--- the site's setups: downloaded every few seconds; with UseSiteMatch a signal is sent only if the site has the same setup ---
string g_siteBody = "";      // the last list from the site
uint   g_siteAt   = 0;       // when it was downloaded (tick count); 0 = never
uint   g_siteTry  = 0;
string g_siteWhy  = "";      // why the last download failed

string JsStr(string obj, string key)
{
   string k = "\"" + key + "\":\"";
   int a = StringFind(obj, k);
   if(a < 0) return "";
   a += StringLen(k);
   int b = StringFind(obj, "\"", a);
   return b < 0 ? "" : StringSubstr(obj, a, b - a);
}

double JsNum(string obj, string key)
{
   string k = "\"" + key + "\":";
   int a = StringFind(obj, k);
   if(a < 0) return 0;
   a += StringLen(k);
   int b = a;
   while(b < StringLen(obj))
   {
      ushort ch = StringGetCharacter(obj, b);
      if(ch == ',' || ch == '}') break;
      b++;
   }
   return StringToDouble(StringSubstr(obj, a, b - a));
}

void SiteRefresh()
{
   if(!UseSiteMatch || SignalsKey == "") return;
   if(g_siteTry != 0 && GetTickCount() - g_siteTry < (uint)(MathMax(1, SiteSeconds) * 1000)) return;
   g_siteTry = GetTickCount();
   char post[], res[];
   string rh;
   ResetLastError();
   int code = WebRequest("GET", SiteUrl + "/api/signal-waiting", "Authorization: Bearer " + SignalsKey + "\r\n", 4000, post, res, rh);
   if(code != 200)
   {
      string why = "the site answered " + IntegerToString(code) + " (MT5 error " + IntegerToString(GetLastError()) + ")";
      if(why != g_siteWhy) Print("Site list not downloaded: ", why, ". Check SiteUrl, SignalsKey and Allow WebRequest. Signals are not blocked meanwhile.");
      g_siteWhy = why;
      return;
   }
   g_siteBody = CharArrayToString(res, 0, WHOLE_ARRAY, CP_UTF8);
   g_siteAt = GetTickCount();
   if(g_siteWhy != "") Print("Site list downloaded again.");
   g_siteWhy = "";
}

// true = the site has the same setup (same market, chart and side, entry within SiteTolerancePct). If the list cannot be read, nothing is blocked.
bool SiteMatches(string name, int tfSecs, bool isBuy, double entry)
{
   if(!UseSiteMatch || SignalsKey == "") return true;
   if(g_siteAt == 0 || GetTickCount() - g_siteAt > 180000) return true;
   int p = 0;
   while(true)
   {
      int a = StringFind(g_siteBody, "{\"name\"", p);
      if(a < 0) break;
      int b = StringFind(g_siteBody, "}", a);
      if(b < 0) break;
      string o = StringSubstr(g_siteBody, a, b - a + 1);
      p = b + 1;
      if(JsStr(o, "name") != name) continue;
      if((int)JsNum(o, "tf") != tfSecs) continue;
      if((JsStr(o, "side") == "BUY") != isBuy) continue;
      double se = JsNum(o, "entry");
      if(se <= 0 || entry <= 0) continue;
      if(MathAbs(se - entry) / entry * 100.0 <= SiteTolerancePct) return true;
   }
   return false;
}

void LogSignal(string tfName, bool isBuy, double entry, double stop, double target, string status)
{
   string file = "EpmSignals.csv";
   int h = FileOpen(file, FILE_READ | FILE_WRITE | FILE_CSV | FILE_ANSI | FILE_COMMON | FILE_SHARE_READ | FILE_SHARE_WRITE, ',');
   if(h == INVALID_HANDLE) return;
   if(FileSize(h) == 0) FileWrite(h, "time_gmt", "market", "symbol", "timeframe", "side", "entry", "stop", "target", "what_happened");
   FileSeek(h, 0, SEEK_END);
   FileWrite(h, TimeToString(TimeGMT(), TIME_DATE | TIME_MINUTES | TIME_SECONDS), g_name, g_sym, tfName, isBuy ? "BUY" : "SELL",
             DoubleToString(entry, g_digits), DoubleToString(stop, g_digits), DoubleToString(target, g_digits), status);
   FileClose(h);
}

//--- hand a signal to the EpmTradingBot (it reads these shared values and opens the trade) ---
void PublishSignal(string id, bool isBuy, double ideaFails, int tfSecs)
{
   ulong h = 5381;
   for(int i = 0; i < StringLen(id); i++) h = h * 33 + (ulong)StringGetCharacter(id, i);
   // the "idea fails" level and the chart's candle length: the trading bot closes the trade when a candle closes beyond it
   GlobalVariableSet("EPMIF|" + g_sym + "|" + (string)h, ideaFails);
   GlobalVariableSet("EPMIT|" + g_sym + "|" + (string)h, (double)tfSecs);
   GlobalVariableSet("EPMSM|" + g_sym + "|" + (string)h, (double)((long)TimeCurrent() * 2 + (isBuy ? 1 : 0)));
}

//--- post a sent signal to the site's client mailbox (the client trading bot reads it there) ---
string JsonText(string s)
{
   StringReplace(s, "\\", "/");
   StringReplace(s, "\"", "'");
   return s;
}

bool PostClientSignal(string id, SmcResult &r, int tfSecs)
{
   if(SignalsKey == "") { static bool warned = false; if(!warned) { warned = true; Print("Client mailbox: enter SignalsKey in the robot's inputs, or set ClientFeed to false."); } return false; }
   long off = (long)MathRound(((double)TimeGMT() - (double)TimeCurrent()) / 900.0) * 900;   // server time to GMT: gmt = server + off
   string body = "{\"id\":\"" + JsonText(id) + "\",\"name\":\"" + JsonText(g_name) + "\",\"side\":\"" + (r.isBuy ? "BUY" : "SELL") + "\",\"entry\":" + DoubleToString(r.entry, g_digits) +
                 ",\"stop\":" + DoubleToString(r.stopLoss, g_digits) + ",\"target\":" + DoubleToString(r.takeProfit, g_digits) + ",\"tf\":" + IntegerToString(tfSecs) +
                 ",\"ideaFails\":" + DoubleToString(r.stopLoss, g_digits) +
                 // the plan the client bot draws (no strategy: only where the zone, the break and the target are)
                 ",\"zoneTop\":" + DoubleToString(r.zoneTop, g_digits) + ",\"zoneBottom\":" + DoubleToString(r.zoneBottom, g_digits) + ",\"zoneStart\":" + IntegerToString(r.zoneStartTime + off) +
                 ",\"bosLevel\":" + DoubleToString(r.bosLevel, g_digits) + ",\"bosFrom\":" + IntegerToString(r.bosFrom + off) + ",\"bosTo\":" + IntegerToString(r.bosTo + off) +
                 ",\"liq\":" + DoubleToString(r.targetPrice, g_digits) +
                 ",\"sweep\":" + DoubleToString((r.hasMajor && r.majorTo > 0) ? r.majorPrice : 0, g_digits) + ",\"sweepTime\":" + IntegerToString((r.hasMajor && r.majorTo > 0) ? r.majorTo + off : 0) +
                 // the candles of the chart picture sent to Telegram / WhatsApp
                 ",\"candles\":" + CandlesJson(g_sym, PeriodOfSecs(tfSecs), 0, 70, g_digits) + "}";
   char post[], res[];
   string rh;
   int n = StringToCharArray(body, post, 0, WHOLE_ARRAY, CP_UTF8);
   ArrayResize(post, n - 1);                                              // without the closing zero
   int http = -1;
   for(int tryNo = 0; tryNo < 2 && http != 200; tryNo++)                  // one more try if the first one fails
   {
      ResetLastError();
      http = WebRequest("POST", SiteUrl + "/api/client-signals", "Content-Type: application/json\r\nAuthorization: Bearer " + SignalsKey + "\r\n", tryNo == 0 ? 8000 : 4000, post, res, rh);   // the site also draws the picture and sends it to Telegram: allow time
      if(http == 401 || http == 400) break;                               // a wrong key or a bad signal will not get better by trying again
   }
   if(http == 200) { Print("Client mailbox: ", g_name, " ", (r.isBuy ? "BUY" : "SELL"), " posted."); return true; }
   else Print("Client mailbox: NOT posted (", g_name, "): the site answered ", http, " (MT5 error ", GetLastError(), "). Check SiteUrl, SignalsKey and Allow WebRequest.");
   return false;
}

//==================== RING, LOT AND RULES REMINDER (you place the trades by hand) ====================
bool     g_ringOn = false;
ulong    g_ringStart = 0, g_ringLast = 0;
string   g_ringSym = "", g_ringSnd = "", g_ringName = "";
bool     g_ringBuy = false;
double   g_ringEntry = 0, g_ringStop = 0, g_ringTp = 0;

// the lot to write on a signal: forex pairs 5, everything else 3 (the competition's maximum)
double CompLot(string name)
{
   string pre[] = {"XAU","XAG","BTC","ETH","LTC","XRP","SOL","DOG","BCH"};
   bool fx = (StringLen(name) == 6);
   for(int i = 0; i < ArraySize(pre) && fx; i++) if(StringFind(name, pre[i]) == 0) fx = false;
   return fx ? LotForex : LotOther;
}

bool IsCrypto(string name)
{
   string pre[] = {"BTC","ETH","LTC","XRP","SOL","DOG","BCH"};
   for(int i = 0; i < ArraySize(pre); i++) if(StringFind(name, pre[i]) == 0) return true;
   return false;
}

// sent signals still being followed
int RunningSignals()
{
   int n = 0;
   for(int i = 0; i < ArraySize(g_trk); i++) if(g_trk[i].shadow == "" && !g_trk[i].ladDone) n++;
   return n;
}

void StopRing(string why)
{
   if(!g_ringOn) return;
   g_ringOn = false;
   ObjectDelete(0, "EPM_STOPRING");
   ChartRedraw(0);
   Print("Ringtone stopped: ", why);
}

void StartRing(string name, string sym, bool buy, double entry, double stop, double tp)
{
   if(!RepeatRing || !SoundOnSignal) return;
   g_ringOn = true; g_ringStart = GetTickCount64(); g_ringLast = g_ringStart;
   g_ringSym = sym; g_ringName = name; g_ringBuy = buy; g_ringEntry = entry; g_ringStop = stop; g_ringTp = tp;
   g_ringSnd = buy ? SoundBuy : SoundSell;
   string b = "EPM_STOPRING";
   if(ObjectFind(0, b) < 0)
   {
      if(!ObjectCreate(0, b, OBJ_BUTTON, 0, 0, 0)) return;
      ObjectSetInteger(0, b, OBJPROP_XDISTANCE, 8);
      ObjectSetInteger(0, b, OBJPROP_YDISTANCE, 62);
      ObjectSetInteger(0, b, OBJPROP_XSIZE, 300);
      ObjectSetInteger(0, b, OBJPROP_YSIZE, 34);
      ObjectSetInteger(0, b, OBJPROP_FONTSIZE, 11);
      ObjectSetInteger(0, b, OBJPROP_COLOR, clrWhite);
      ObjectSetInteger(0, b, OBJPROP_BGCOLOR, clrCrimson);
      ObjectSetInteger(0, b, OBJPROP_BORDER_COLOR, clrWhite);
      ObjectSetInteger(0, b, OBJPROP_SELECTABLE, false);
      ObjectSetInteger(0, b, OBJPROP_HIDDEN, true);
      ObjectSetInteger(0, b, OBJPROP_ZORDER, 100);
   }
   ObjectSetString(0, b, OBJPROP_TEXT, "STOP RING  " + (buy ? "BUY " : "SELL ") + name);
   ObjectSetInteger(0, b, OBJPROP_STATE, false);
   ChartRedraw(0);
}

// called 4 times a second: rings again every RingEverySeconds and stops the ring when it should
void RingTick()
{
   if(!g_ringOn) return;
   ulong now = GetTickCount64();
   if((long)(now - g_ringStart) >= (long)RingMaxSeconds * 1000) { StopRing("time is up"); return; }
   double bid = SymbolInfoDouble(g_ringSym, SYMBOL_BID), ask = SymbolInfoDouble(g_ringSym, SYMBOL_ASK);
   if(bid > 0 && ask > 0)
   {
      double risk = MathAbs(g_ringEntry - g_ringStop);
      double px = g_ringBuy ? bid : ask;
      bool hitStop = g_ringBuy ? (bid <= g_ringStop) : (ask >= g_ringStop);
      bool hitTp   = g_ringBuy ? (bid >= g_ringTp)   : (ask <= g_ringTp);
      if(hitStop) { StopRing("price reached the stop of " + g_ringName); return; }
      if(hitTp)   { StopRing("price reached the target of " + g_ringName); return; }
      if(risk > 0 && MathAbs(px - g_ringEntry) > RingMaxRunRisk * risk) { StopRing("price ran away from the entry of " + g_ringName + " (signal no longer valid)"); return; }
   }
   if((long)(now - g_ringLast) >= (long)RingEverySeconds * 1000) { g_ringLast = now; PlaySound(g_ringSnd); }
}

//==================== BIG DAY ALERT: several markets signal the same direction close together ====================
struct BigSig { long t; string name; bool buy; long start; };
BigSig g_big[];
long   g_bigLast[2] = {0, 0};

bool IsMetalName(string n) { return StringFind(n, "XAU") == 0 || StringFind(n, "XAG") == 0; }
bool IsIndexName(string n)
{
   string idx[] = {"Germany 40","France 40","Europe 50","UK 100","US Tech 100","Wall Street 30","US 500","US Small Cap 2000","Netherlands 25","Australia 200","Hong Kong 50","Japan 225","Swiss 20","Spain 35"};
   for(int i = 0; i < ArraySize(idx); i++) if(n == idx[i]) return true;
   return false;
}

void BigDayCheck(string name, bool buy, long start)
{
   if(!BigDayAlert || IsCrypto(name)) return;          // crypto is not part of the FundedNext basket
   long now = (long)TimeCurrent();
   // remember this signal, forget the old ones
   int keep = 0;
   for(int i = 0; i < ArraySize(g_big); i++)
      if(now - g_big[i].t <= (long)BigDayMinutes * 60) { if(keep != i) g_big[keep] = g_big[i]; keep++; }
   ArrayResize(g_big, keep + 1);
   g_big[keep].t = now; g_big[keep].name = name; g_big[keep].buy = buy; g_big[keep].start = start;
   // different markets, same direction
   string list = "";
   int n = 0; bool metal = false, index = false;
   string firstName = ""; long firstStart = 0; long firstT = 0;
   for(int i = 0; i < ArraySize(g_big); i++)
   {
      if(g_big[i].buy != buy) continue;
      if(StringFind("|" + list + "|", "|" + g_big[i].name + "|") >= 0) continue;
      list += (list == "" ? "" : "|") + g_big[i].name;
      n++;
      if(IsMetalName(g_big[i].name)) metal = true;
      if(IsIndexName(g_big[i].name)) index = true;
      if(firstT == 0 || g_big[i].t < firstT) { firstT = g_big[i].t; firstName = g_big[i].name; firstStart = g_big[i].start; }
   }
   if(n < BigDayMarkets) return;
   if(BigDayNeedMetalIndex && !(metal && index)) return;
   int sd = buy ? 1 : 0;
   if(now - g_bigLast[sd] < 7200) return;               // once per direction every 2 hours
   g_bigLast[sd] = now;
   // how is the FIRST trade of the group doing?
   string st = "first trade (" + firstName + "): status unknown";
   for(int i = 0; i < ArraySize(g_trk); i++)
   {
      if(g_trk[i].shadow != "" || g_trk[i].name != firstName) continue;
      if(MathAbs(g_trk[i].start - firstStart) > 120) continue;
      if(g_trk[i].fixedDone) st = "first trade (" + firstName + ") " + (g_trk[i].fixedRes == "TARGET hit" ? "REACHED ITS TP - confirmed, you can scale up" : "was STOPPED - possible false alarm, do NOT scale up");
      else st = "first trade (" + firstName + ") is still running - scale up only if it is in profit";
      break;
   }
   StringReplace(list, "|", ", ");
   string msg = "BIG DAY? " + IntegerToString(n) + " markets " + (buy ? "BUY" : "SELL") + " within " + IntegerToString(BigDayMinutes) + " min: " + list + "  |  " + st
              + "  |  if confirmed: up to 5 positions at max lots, each with its stop, let them run";
   Print(msg);
   if(PopupAlert) Alert(msg);
   if(SoundOnSignal) PlaySound(SoundBigDay);
   if(PhonePush) SendNotification("BIG DAY? " + IntegerToString(n) + " markets " + (buy ? "BUY" : "SELL"));
}

//--- one look at one timeframe ----------------------------------------
void LookAt(ENUM_TIMEFRAMES tf, int slot)
{
   int secs = PeriodSeconds(tf);
   MqlRates rates[];
   ArraySetAsSeries(rates, false);
   int got = CopyRates(g_sym, tf, 0, SMC_MAX_CANDLES + 2, rates);
   if(got < SMC_MIN_CANDLES + 2) { g_status[slot] = TfName(tf) + ": loading candles..."; return; }
   long now = (long)TimeCurrent();
   bool forming = ((long)rates[got - 1].time + secs > now);
   int closedN = forming ? got - 1 : got;
   CandleList closed;
   RefreshVolume(slot, tf);
   LoadFineMinutes((long)rates[0].time, now);
   g_tfSecs = secs;
   for(int i = 0; i < closedN; i++) closed.Add((long)rates[i].time, rates[i].open, rates[i].high, rates[i].low, rates[i].close, VolumeOf(slot, (long)rates[i].time, rates[i].tick_volume));
   SmcResult r;
   if(forming) AnalyseSmc(closed, true, (long)rates[got - 1].time, rates[got - 1].open, rates[got - 1].high, rates[got - 1].low, rates[got - 1].close, now, r);
   else        AnalyseSmc(closed, false, 0, 0, 0, 0, 0, now, r);
   g_status[slot] = TfName(tf) + ": " + StateText(r);

   if(DrawOnChart && slot == g_drawSlot && g_sym == _Symbol)
   {
      string key = IntegerToString((long)r.found) + "|" + IntegerToString(r.state) + "|" + IntegerToString(r.zoneStartTime) + "|" + DoubleToString(r.entry, 5) + "|" + DoubleToString(r.stopLoss, 5)
                 + "|" + IntegerToString((long)r.touched) + "|" + DoubleToString(r.mssPrice, 5) + "|" + DoubleToString(r.majorPrice, 5) + "|" + DoubleToString(r.minorPrice, 5) + "|" + IntegerToString(r.lastClosedTime)
                 + "|" + IntegerToString(r.ctl.who) + "|" + IntegerToString(r.ctl.nEvents) + "|" + IntegerToString(r.entryTime) + "|" + IntegerToString(r.exitTime) + "|" + IntegerToString(r.ilCount);
      if(key != g_lastDrawKey[slot])
      {
         g_lastDrawKey[slot] = key;
         DrawAll(r, secs, r.lastClosedTime > 0 ? r.lastClosedTime : (long)rates[closedN - 1].time);
      }
   }

   if(!r.found || !r.hasRef) return;
   if(r.state != ST_WAIT_ZONE && r.state != ST_SWEEP && r.state != ST_READY) return;
   bool sell = !r.isBuy;
   bool ordered = sell ? (r.takeProfit < r.entry && r.entry < r.stopLoss) : (r.stopLoss < r.entry && r.entry < r.takeProfit);
   if(!ordered) return;
   string id = g_name + "|" + TfName(tf) + "|" + (r.isBuy ? "BUY" : "SELL") + "|" + IntegerToString(r.zoneStartTime);
   if(GlobalVariableCheck(SeenKey(id))) return;
   long touchTime = 0;
   int tch = EntryTouch(r, now, touchTime);
   if(tch != 1) return;
   long rawTouch = touchTime;                      // the real touch, for the result tracker
   // the robot can only know the entry when its candle has closed. A touch inside that last closed candle is counted from the
   // close, if price is still close to the entry (so it is a real "right now" entry, not a guess)
   long eff = touchTime;
   long knownAt = r.lastClosedTime + secs;
   if(touchTime < knownAt && touchTime >= r.lastClosedTime)
   {
      bool closeEnough = true;                                  // the age is counted from the candle close
      if(LateTolerance > 0)                              // optional guard: only if price is still near the entry
      {
         double px = sell ? SymbolInfoDouble(g_sym, SYMBOL_BID) : SymbolInfoDouble(g_sym, SYMBOL_ASK);
         double risk = MathAbs(r.stopLoss - r.entry);
         closeEnough = (risk > 0 && MathAbs(px - r.entry) <= LateTolerance * risk);
      }
      if(closeEnough) eff = knownAt;
   }
   // news: hold the signal (nothing is marked as seen, so it can still go out while it is fresh)
   string why = "";
   if(now - eff <= FreshSeconds && NewsBlocks(why))
   {
      if(now - g_newsAt > 300) { g_newsAt = now; Print("Signal held for news: ", g_name, " ", TfName(tf), " - ", why); }
      return;
   }
   touchTime = eff;
   // top-down: against the 4h or the 1h direction = not sent (marked as seen so it is announced only once)
   if(UseTopDown)
   {
      int ctl4 = Use4hFilter ? HtfControl(g_sym, PERIOD_H4) : 0;
      int ctl1 = HtfControl(g_sym, PERIOD_H1);
      int ctl = 0;
      bool against = (ctl4 > 0 && !r.isBuy) || (ctl4 < 0 && r.isBuy) || (ctl1 > 0 && !r.isBuy) || (ctl1 < 0 && r.isBuy);
      if(against)
      {
         ctl = ((ctl4 > 0 && !r.isBuy) || (ctl4 < 0 && r.isBuy)) ? ctl4 : ctl1;
         GlobalVariableSet(SeenKey(id), 1);
         string why1 = (r.isBuy ? "BUY " : "SELL ") + g_name + " " + TfName(tf) + " skipped: against the 4h/1h direction (" + (ctl > 0 ? "buyers" : "sellers") + " in control)";
         Print(why1);
         LogSignal(TfName(tf), r.isBuy, r.entry, r.stopLoss, r.takeProfit, "skipped, against the 4h/1h direction");
         if(ShadowTrack) TrackAdd(TfName(tf), r.isBuy, r.entry, r.stopLoss, r.takeProfit, rawTouch, "against the 4h/1h direction");
         return;
      }
   }
   // lower charts and the broker's price: skipped signals are announced once
   {
      string skip = "";
      if(UseTopDown && Use15mCheck)
      {
         int c15 = HtfControl(g_sym, PERIOD_M15);
         if((c15 > 0 && !r.isBuy) || (c15 < 0 && r.isBuy)) skip = "against the 15m direction (" + (c15 > 0 ? "buyers" : "sellers") + " in control)";
      }
      if(skip == "" && UseWickCheck)
      {
         int wk = WickRejection(g_sym, tf);
         if(wk < 0 && r.isBuy)  skip = "a rejection wick from a high just formed";
         if(wk > 0 && !r.isBuy) skip = "a rejection wick from a low just formed";
      }
      if(skip == "" && UsePremDisc && !PremDiscOk(g_sym, tf, r.entry, r.isBuy))
         skip = r.isBuy ? "a BUY in premium (upper half of the recent range)" : "a SELL in discount (lower half of the recent range)";
      if(skip == "" && UseDisplacement && !DisplacementOk(g_sym, tf, r.isBuy))
         skip = "no strong displacement candle in the setup's direction";
      if(skip == "" && UseBreakHold && !BreakHoldOk(g_sym, tf, r.isBuy, r.bosLevel, r.bosTo))
         skip = "the break of structure did not hold (price closed back over the broken level)";
      if(skip == "" && UseZoneReject && !ZoneRejectOk(g_sym, tf, r.isBuy, r.entry, r.zoneTop, r.zoneBottom))
         skip = "the zone did not reject price (closed through it, or no rejection candle)";
      if(skip == "" && UseRoomCheck && !RoomOk(g_sym, r.isBuy, r.entry, r.stopLoss, r.takeProfit))
         skip = "no room left: the target is closer than the stop, or price already ran half the way";
      if(skip == "" && MaxSpreadShare > 0)
      {
         double spr = SymbolInfoDouble(g_sym, SYMBOL_ASK) - SymbolInfoDouble(g_sym, SYMBOL_BID);
         double dist = MathAbs(r.takeProfit - r.entry);
         if(dist > 0 && spr > MaxSpreadShare * dist) skip = "the spread (" + DoubleToString(spr, g_digits) + ") is too big for the target distance (" + DoubleToString(dist, g_digits) + ")";
      }
      if(skip == "" && UseSiteMatch && !SiteMatches(g_name, secs, r.isBuy, r.entry))
      {
         // the site's list may not have this setup yet (it is refreshed every minute): wait for it while the touch is still fresh
         if(now - touchTime <= FreshSeconds) return;
         skip = "the site has no matching setup";
      }
      if(skip == "" && IsWatchOnly(g_sym)) skip = "watch only (this market is only being studied)";
      if(skip != "")
      {
         GlobalVariableSet(SeenKey(id), 1);
         Print((r.isBuy ? "BUY " : "SELL ") + g_name + " " + TfName(tf) + " skipped: " + skip);
         LogSignal(TfName(tf), r.isBuy, r.entry, r.stopLoss, r.takeProfit, "skipped: " + skip);
         if(ShadowTrack) TrackAdd(TfName(tf), r.isBuy, r.entry, r.stopLoss, r.takeProfit, rawTouch, skip);
         return;
      }
   }
   // a signal: once per setup
   GlobalVariableSet(SeenKey(id), 1);
   TrackAdd(TfName(tf), r.isBuy, r.entry, r.stopLoss, r.takeProfit, rawTouch);
   string msg = "SIGNAL " + (r.isBuy ? "BUY " : "SELL ") + g_name + " " + TfName(tf) + "  entry " + DoubleToString(r.entry, g_digits) + "  stop " + DoubleToString(r.stopLoss, g_digits) + "  target " + DoubleToString(r.takeProfit, g_digits);
   if(now - touchTime > FreshSeconds) { Print(msg, "  - too late (", (int)(now - touchTime), " s after the touch), not traded"); LogSignal(TfName(tf), r.isBuy, r.entry, r.stopLoss, r.takeProfit, "too late (" + IntegerToString((int)(now - touchTime)) + " s after the touch), not traded"); return; }
   Print(msg);
   string extra = "";
   if(IsCrypto(g_name)) extra += "  |  CRYPTO: BLUE GUARDIAN ONLY (not allowed on FundedNext), leverage 1:2";
   else if(ShowLot) extra += "  |  LOT " + DoubleToString(CompLot(g_name), 0) + " (the most allowed)";
   extra += "  |  running now: " + IntegerToString(RunningSignals());
   if(RulesLine != "") extra += "  |  RULES: " + RulesLine;
   if(PopupAlert) Alert(msg + extra);
   if(SoundOnSignal) { PlaySound(r.isBuy ? SoundBuy : SoundSell); StartRing(g_name, g_sym, r.isBuy, r.entry, r.stopLoss, r.takeProfit); }
   BigDayCheck(g_name, r.isBuy, rawTouch);
   if(PhonePush) SendNotification(msg + (IsCrypto(g_name) ? "  BLUE GUARDIAN ONLY" : (ShowLot ? "  LOT " + DoubleToString(CompLot(g_name), 0) : "")));
   // your own trading comes first; the post to the site (picture, Telegram, clients) can take a few seconds and never delays a trade
   bool toSite = ClientFeed && SessionOk(touchTime);
   int trkIdx = ArraySize(g_trk) - 1;                    // the tracker line made for this signal a moment ago
   if(!TradeEnabled)
   {
      if(SendToTradingBot && SessionOk(touchTime)) { PublishSignal(id, r.isBuy, r.stopLoss, secs); Print("Signal handed to EpmTradingBot."); LogSignal(TfName(tf), r.isBuy, r.entry, r.stopLoss, r.takeProfit, "handed to EpmTradingBot"); }
      else { Print("Stage 1: TradeEnabled is false, no trade opened."); LogSignal(TfName(tf), r.isBuy, r.entry, r.stopLoss, r.takeProfit, "alert only, not traded"); }
   }
   else if(!SessionOk(touchTime)) { Print("Not traded: outside the trading hours (", Sessions, " GMT)"); LogSignal(TfName(tf), r.isBuy, r.entry, r.stopLoss, r.takeProfit, "outside trading hours, not traded"); }
   else
   {
      LogSignal(TfName(tf), r.isBuy, r.entry, r.stopLoss, r.takeProfit, "traded by this robot");
      OpenTrade(id, r.isBuy);
   }
   if(toSite && PostClientSignal(id, r, secs) && trkIdx >= 0 && trkIdx < ArraySize(g_trk) && g_trk[trkIdx].shadow == "") g_trk[trkIdx].id = id;   // from now on its results are announced too
   PendingSave();
}

//--- events ----------------------------------------------------------
//+------------------------------------------------------------------+
//| News numbers: the MT5 calendar's real (actual) number of each     |
//| release goes to the site (the News page shows it). Only ONE robot |
//| in the terminal sends (the others stay quiet), so nothing is sent |
//| twice. It does not trade.                                         |
//+------------------------------------------------------------------+
ulong  g_newsSent[];
string g_newsWhy = "";
uint   g_newsLast = 0;

bool NewsWasSent(ulong id) { for(int i = 0; i < ArraySize(g_newsSent); i++) if(g_newsSent[i] == id) return true; return false; }
void NewsMarkSent(ulong id)
{
   int n = ArraySize(g_newsSent);
   if(n > 2000) { ArrayRemove(g_newsSent, 0, 1000); n = ArraySize(g_newsSent); }
   ArrayResize(g_newsSent, n + 1);
   g_newsSent[n] = id;
}
string NewsJ(string t) { StringReplace(t, "\\", "/"); StringReplace(t, "\"", "'"); StringReplace(t, "\r", " "); StringReplace(t, "\n", " "); return t; }
string NewsFmt(double v, const MqlCalendarEvent &ev)
{
   string t = DoubleToString(v, (int)ev.digits);
   if(ev.unit == CALENDAR_UNIT_PERCENT) t += "%";
   switch(ev.multiplier)
   {
      case CALENDAR_MULTIPLIER_THOUSANDS:  t += "K"; break;
      case CALENDAR_MULTIPLIER_MILLIONS:   t += "M"; break;
      case CALENDAR_MULTIPLIER_BILLIONS:   t += "B"; break;
      case CALENDAR_MULTIPLIER_TRILLIONS:  t += "T"; break;
   }
   return t;
}

// true only for the one robot that owns the job (the owner refreshes a heartbeat; if it stops, another takes over)
bool NewsIAmOwner()
{
   string gOwner = "EpmNewsOwner", gBeat = "EpmNewsBeat";
   double me = (double)ChartID();
   double now = (double)TimeLocal();
   if(GlobalVariableCheck(gOwner) && GlobalVariableCheck(gBeat))
   {
      double owner = GlobalVariableGet(gOwner);
      double beat = GlobalVariableGet(gBeat);
      if(owner != me && now - beat < 30) return false;
   }
   GlobalVariableSet(gOwner, me);
   GlobalVariableSet(gBeat, now);
   return true;
}

void NewsPoll()
{
   if(!SendNewsActuals || SignalsKey == "") return;
   if(GetTickCount() - g_newsLast < (uint)(MathMax(2, NewsPollSeconds) * 1000)) return;
   g_newsLast = GetTickCount();
   if(!NewsIAmOwner()) return;
   datetime nowSrv = TimeTradeServer();
   long off = (long)(TimeGMT() - nowSrv);
   off = (off >= 0 ? (off + 450) / 900 : (off - 450) / 900) * 900;       // server time -> GMT, in whole quarter hours
   string cur[];
   StringSplit(NewsCurrencies, ',', cur);
   string items = "";
   ulong ids[];
   int count = 0;
   for(int c = 0; c < ArraySize(cur); c++)
   {
      string code = cur[c];
      StringTrimLeft(code); StringTrimRight(code);
      MqlCalendarValue vals[];
      int total = CalendarValueHistory(vals, nowSrv - NewsHoursBack * 3600, nowSrv + 60, NULL, code);
      for(int k = 0; k < total; k++)
      {
         if(!vals[k].HasActualValue() || NewsWasSent(vals[k].id)) continue;
         MqlCalendarEvent ev;
         if(!CalendarEventById(vals[k].event_id, ev)) continue;
         if(ev.type != CALENDAR_TYPE_INDICATOR) continue;
         if(ev.importance != CALENDAR_IMPORTANCE_HIGH && (NewsHighOnly || ev.importance != CALENDAR_IMPORTANCE_MODERATE)) continue;
         string f = vals[k].HasForecastValue() ? NewsFmt(vals[k].GetForecastValue(), ev) : "";
         string pv = vals[k].HasPreviousValue() ? NewsFmt(vals[k].GetPreviousValue(), ev) : "";
         string item = StringFormat("{\"t\":%I64d,\"c\":\"%s\",\"n\":\"%s\",\"a\":\"%s\",\"f\":\"%s\",\"p\":\"%s\"}",
                                    (long)vals[k].time + off, code, NewsJ(ev.name), NewsFmt(vals[k].GetActualValue(), ev), f, pv);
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
   int http = WebRequest("POST", SiteUrl + "/api/news", "Content-Type: application/json\r\nAuthorization: Bearer " + SignalsKey + "\r\n", 4000, post, res, rh);
   if(http != 200)
   {
      string why = "the site answered " + IntegerToString(http) + " (MT5 error " + IntegerToString(GetLastError()) + ")";
      if(why != g_newsWhy) Print("News numbers not sent: ", why, ". Check SiteUrl, SignalsKey and Allow WebRequest. Will try again.");
      g_newsWhy = why;
      return;
   }
   if(g_newsWhy != "") Print("News numbers: sending works again.");
   g_newsWhy = "";
   for(int i = 0; i < count; i++) NewsMarkSent(ids[i]);
   PrintFormat("News numbers: sent %d release(s) to the site.", count);
}

int OnInit()
{
   LoadMap();
   LoadLevels(LadderLevels);
   // the markets to watch: every market in MarketMap (WatchAllMarkets) or only this chart's
   g_nMarkets = 0;
   string curName = _Symbol; double curLots = Lots;
   bool inMap = false;
   for(int i = 0; i < ArraySize(g_symbols); i++)
      if(g_symbols[i] == _Symbol) { inMap = true; curName = g_names[i]; curLots = g_lots[i] > 0 ? g_lots[i] : Lots; }
   for(int pass = 0; pass < 2; pass++)
   {
      int count = (pass == 0) ? ((WatchAllMarkets || StudyMarkets) ? ArraySize(g_symbols) : 0) : 1;
      for(int i = 0; i < count; i++)
      {
         if(pass == 0 && !WatchAllMarkets && !g_watchOnly[i]) continue;   // study copy: only the study markets
         string sy = (pass == 0) ? g_symbols[i] : _Symbol;
         string nm = (pass == 0) ? g_names[i] : curName;
         double lt = (pass == 0) ? (g_lots[i] > 0 ? g_lots[i] : Lots) : curLots;
         if(pass == 1 && WatchAllMarkets && inMap) continue;       // already in the list
         bool dup = false;
         for(int z = 0; z < g_nMarkets; z++) if(g_mSym[z] == sy) dup = true;
         if(dup) continue;
         if(sy != _Symbol && !SymbolSelect(sy, true)) { Print("Symbol not found on this account, skipped: ", sy); continue; }
         int k = g_nMarkets;
         ArrayResize(g_mSym, k + 1); ArrayResize(g_mName, k + 1); ArrayResize(g_mLots, k + 1); ArrayResize(g_mBin, k + 1); ArrayResize(g_mYahoo, k + 1);
         g_mSym[k] = sy; g_mName[k] = nm; g_mLots[k] = lt;
         g_mBin[k] = BinanceSymbolOf(sy);
         g_mYahoo[k] = (g_mBin[k] == "") ? YahooSymbolOf(nm, sy) : "";
         g_nMarkets++;
      }
   }
   ArrayResize(g_vb, g_nMarkets * 3);
   for(int i = 0; i < g_nMarkets * 3; i++) { g_vb[i].last = 0; g_vb[i].failAt = 0; g_vb[i].warned = false; }
   SelectMarket(0);
   string ss[];
   if(StringSplit(Sessions, '-', ss) == 2) { g_sessFrom = (int)StringToInteger(Trim(ss[0])); g_sessTo = (int)StringToInteger(Trim(ss[1])); }
   // the setup drawn follows the chart timeframe: M1-M5 charts show the M5 setup, M15 and higher show the M15 setup
   g_drawSlot = (UseM15 && (PeriodSeconds(_Period) >= 900 || !UseM5)) ? 1 : 0;
   trade.SetExpertMagicNumber(MagicNumber);
   trade.SetDeviationInPoints(100);
   trade.SetTypeFilling(ORDER_FILLING_FOK);
   g_lastDrawKey[0] = ""; g_lastDrawKey[1] = ""; g_status[0] = ""; g_status[1] = "";
   if(DrawOnChart)
   {
      ChartSetInteger(0, CHART_SHIFT, true);               // empty space on the right for the names, like the site
      ChartSetDouble(0, CHART_SHIFT_SIZE, 35.0);
   }
   if(DrawOnChart) MakeAbrButton();
   MakeScoreButton();
   EventSetMillisecondTimer(250);
   string lst = "";
   for(int i = 0; i < g_nMarkets; i++) lst += (i > 0 ? ", " : "") + g_mName[i] + " (" + g_mSym[i] + ")" + (g_mBin[i] != "" ? " Binance volume" : (g_mYahoo[i] != "" ? " futures volume " + g_mYahoo[i] : " tick volume"));
   PendingLoad();                                           // signals that were being followed before a restart
   Print("EPM Smart Money robot started. Watching ", g_nMarkets, " market(s): ", lst, ". ", TradeEnabled ? "TRADING IS ON." : "Signals only (handed to EpmTradingBot if SendToTradingBot).");
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   PendingSave();
   ObjectsDeleteAll(0, "EPM_");
   Comment("");
}

// log only: says in the Experts tab which part of the robot was slow (nothing else is changed by it)
void SlowLog(string what, uint t0)
{
   if(SlowLogMs <= 0) return;
   uint d = GetTickCount() - t0;
   if(d >= (uint)SlowLogMs) Print("EPM SLOW: ", what, " took ", d, " ms (chart ", _Symbol, ")");
}

void OnTimer()
{
   static long tick = 0;
   static uint lastHeavy = 0;
   static uint lastCall = 0;
   uint nowT = GetTickCount();
   // the timer should come about every 250 ms: a long gap means the robot was busy (or MT5 was) and could not answer clicks
   if(SlowLogMs > 0 && lastCall > 0 && nowT - lastCall > 1500) Print("EPM SLOW: the robot was busy for ", nowT - lastCall, " ms before this tick (chart ", _Symbol, ")");
   lastCall = nowT;
   RingTick();                                            // repeating ringtone (light: 4 times a second)
   UpdateCandleTimer();                                   // the clock is light: it runs 4 times a second so it stays smooth
   if(GetTickCount() - lastHeavy < 2000) return;          // the heavy work runs every 2 seconds, so the clock is blocked less often
   lastHeavy = GetTickCount();
   tick++;
   uint t0 = GetTickCount();
   if(tick % 20 == 0) { TrackUpdate(); SlowLog("TrackUpdate (results files)", t0); }
   t0 = GetTickCount();
   if(g_scoreOpen && tick % 30 == 0) { BuildScore(); SlowLog("score panel", t0); }
   t0 = GetTickCount();
   ManageLadder();
   SlowLog("ManageLadder", t0);
   t0 = GetTickCount();
   SiteRefresh();
   SlowLog("site call (SiteRefresh)", t0);
   t0 = GetTickCount();
   NewsPoll();
   SlowLog("news (NewsPoll)", t0);
   // each market is looked at every 3 seconds (spreads the work)
   for(int m = 0; m < g_nMarkets; m++)
   {
      if(g_nMarkets > 1 && (m % 3) != (int)(tick % 3)) continue;
      t0 = GetTickCount();
      SelectMarket(m);
      if(UseM5)  LookAt(PERIOD_M5, 0);
      if(UseM15) LookAt(PERIOD_M15, 1);
      SlowLog("looking at " + g_mName[m], t0);
   }
}

void OnChartEvent(const int id, const long &lparam, const double &dparam, const string &sparam)
{
   if(id == CHARTEVENT_OBJECT_CLICK && sparam == "EPM_STOPRING") { StopRing("you pressed STOP"); return; }
   if(id == CHARTEVENT_OBJECT_CLICK && sparam == "EPM_ABRBTN")
   {
      g_abrOpen = !g_abrOpen;
      ObjectSetInteger(0, "EPM_ABRBTN", OBJPROP_STATE, false);
      StyleBtn("EPM_ABRBTN", g_abrOpen);
      uint tA = GetTickCount();
      BuildAbr();
      SlowLog("ABR click", tA);
      return;
   }
   if(id == CHARTEVENT_OBJECT_CLICK && sparam == "EPM_SCOREBTN")
   {
      g_scoreOpen = !g_scoreOpen;
      ObjectSetInteger(0, "EPM_SCOREBTN", OBJPROP_STATE, false);
      StyleBtn("EPM_SCOREBTN", g_scoreOpen);
      uint tS = GetTickCount();
      BuildScore();
      SlowLog("SCORE click", tS);
      return;
   }
   if(id == CHARTEVENT_CHART_CHANGE && DrawOnChart && (g_nTg > 0 || g_nLb > 0))
   {
      uint tD = GetTickCount();
      Declutter();
      SlowLog("tidy names on chart (Declutter)", tD);
   }
}

void OnTick() { ManageLadder(); }
