// Offline diagram of this order's accepted positions. No map SDK, network or live GPS.
function draw(canvas, width, height, s) {
  const route=s.site.points, location=s.vehicle.point;
  const track=s.trace.concat([location]);
  const x=route.concat(track).map(p=>p.longitude),y=route.concat(track).map(p=>p.latitude);
  const lon=(Math.min(...x)+Math.max(...x))/2,lat=(Math.min(...y)+Math.max(...y))/2;
  const fx=Math.cos(lat*Math.PI/180);
  const k=Math.min((width-36)/((Math.max(...x)-Math.min(...x))*fx),(height-32)/(Math.max(...y)-Math.min(...y)));
  const xy=p=>[width/2+(p.longitude-lon)*k*fx,height/2-(p.latitude-lat)*k];
  const ctx=canvas.getContext('2d');
  ctx.setTransform(2,0,0,2,0,0);
  ctx.clearRect(0,0,width,height);
  ctx.lineJoin='round';
  ctx.lineCap='round';
  const path=(pts,color,weight)=>{
    ctx.beginPath();
    pts.forEach((point,i)=>{
      const p=xy(point);
      if(i===0)ctx.moveTo(p[0],p[1]);else ctx.lineTo(p[0],p[1]);
    });
    ctx.strokeStyle=color;
    ctx.lineWidth=weight;
    ctx.stroke();
  };
  path(route,'#adccbf',6);
  path(track,'#216c86',3);
  const p=xy(location);
  ctx.beginPath();ctx.arc(p[0],p[1],6,0,2*Math.PI);
  ctx.fillStyle='#d84c16';ctx.fill();
  ctx.strokeStyle='#ffffff';ctx.lineWidth=2;ctx.stroke();
}
module.exports={draw};
