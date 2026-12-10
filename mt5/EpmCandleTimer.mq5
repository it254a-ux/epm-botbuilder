//+------------------------------------------------------------------+
//| EpmCandleTimer.mq5  -  Executive Prime Markets                    |
//| A small countdown beside the ABR button: the time left until the  |
//| current candle closes (the moment a Smart Money signal appears).  |
//| Independent of the robots: put it in MQL5\Indicators, compile it, |
//| then drag it onto any chart. Works on every timeframe.            |
//+------------------------------------------------------------------+
#property copyright "Executive Prime Markets"
#property version   "1.00"
#property strict
#property indicator_chart_window
#property indicator_buffers 0
#property indicator_plots   0

input int  XPosition = 70;     // distance from the left edge (the ABR button sits at 8 and is 56 wide)
input int  YPosition = 34;     // distance from the top, same row as the ABR button

string g_obj = "EPM_CANDLETIMER";

color Rgb(int r, int g, int b) { return (color)(r | (g << 8) | (b << 16)); }

void Update()
{
   if(ObjectFind(0, g_obj) < 0)
   {
      if(!ObjectCreate(0, g_obj, OBJ_BUTTON, 0, 0, 0)) return;
      ObjectSetInteger(0, g_obj, OBJPROP_XDISTANCE, XPosition);
      ObjectSetInteger(0, g_obj, OBJPROP_YDISTANCE, YPosition);
      ObjectSetInteger(0, g_obj, OBJPROP_XSIZE, 92);
      ObjectSetInteger(0, g_obj, OBJPROP_YSIZE, 22);
      ObjectSetInteger(0, g_obj, OBJPROP_FONTSIZE, 9);
      ObjectSetInteger(0, g_obj, OBJPROP_BGCOLOR, Rgb(30, 34, 45));
      ObjectSetInteger(0, g_obj, OBJPROP_BORDER_COLOR, Rgb(70, 78, 95));
      ObjectSetInteger(0, g_obj, OBJPROP_SELECTABLE, false);
      ObjectSetInteger(0, g_obj, OBJPROP_HIDDEN, true);
   }
   datetime open = iTime(_Symbol, _Period, 0);
   long len = PeriodSeconds(_Period);
   if(open == 0 || len <= 0) return;
   long left = len - ((long)TimeTradeServer() - (long)open);
   if(left < 0) left = 0;
   if(left > len) left = len;
   long h = left / 3600, m = (left % 3600) / 60, s = left % 60;
   string t = h > 0 ? StringFormat("%d:%02d:%02d", (int)h, (int)m, (int)s) : StringFormat("%02d:%02d", (int)m, (int)s);
   string tf = StringSubstr(EnumToString(_Period), 7);        // PERIOD_M5 -> M5
   ObjectSetString(0, g_obj, OBJPROP_TEXT, tf + "  " + t);
   ObjectSetInteger(0, g_obj, OBJPROP_COLOR, left <= 10 ? Rgb(251, 191, 36) : Rgb(226, 232, 240));   // amber in the last 10 seconds
   ChartRedraw(0);
}

int OnInit()
{
   EventSetTimer(1);
   Update();
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   ObjectDelete(0, g_obj);
}

void OnTimer() { Update(); }

int OnCalculate(const int rates_total, const int prev_calculated, const datetime &time[], const double &open[],
                const double &high[], const double &low[], const double &close[], const long &tick_volume[],
                const long &volume[], const int &spread[])
{
   return rates_total;
}
