globalThis.DailySample={
  date:'2026-12-12',demo:true,warnings:[],pricedCalls:107,cost:23.5,
  work:{main:12,sub:17,agents:2,fails:4,minutes:210,plugins:3,skills:8,mcp:4,actions:640,edits:34,searches:17,
    projects:{count:6,advanced:4,focus:105,reported:5,tests:2,fixes:2,pending:1,types:{研究:3}}},
  gateway:{calls:107,failed:2,cancel:1,retry:5,recovered:4,modelCount:3,model:'gpt-6.3-astra',groups:2,route:'smart-split',routeCalls:84,routed:105,providers:2,error:'超时',errorCount:2,input:5800000,output:1200000,cache:48000000,hours:[0,0,0,0,0,0,0,1,3,7,12,6,1,5,9,19,14,8,1,3,6,8,4,0]},
  mask:{looked:107,masked:23,n:87,categories:4}
}

// The sample's 10-minute cells sum to the displayed hourly series.
DailySample.gateway.slots=DailySample.gateway.hours.flatMap((n,h)=>{
  const bins=Array(6).fill(0)
  for(let i=0;i<n;i++) bins[(i*5+h)%6]++
  return bins
})
