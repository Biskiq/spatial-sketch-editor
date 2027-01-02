// Original icon drawings on a 24 grid. "now" is what the editor ships; "atelier" is the proposed set in the repo.
(function(G){
const F=['select','move','rotate','scale','pushpull','measure','draw','snap','lock','erase'],C=['wall','opening','stair','furnish','plant','light'];
const LABEL={select:'Select',move:'Move',rotate:'Turn',scale:'Scale',pushpull:'Push, pull',measure:'Measure',draw:'Draw',snap:'Snap',lock:'Axis lock',erase:'Erase',wall:'Wall',opening:'Opening',stair:'Stair',furnish:'Furnish',plant:'Plant',light:'Light'};
const reed={
 select:'<path d="M6 3.5 18.5 12.3 12.7 13.2 9.6 18.6Z"/>',
 move:'<path d="M12 3.2V20.8M3.2 12H20.8M9.7 5.5 12 3.2 14.3 5.5M9.7 18.5 12 20.8 14.3 18.5M5.5 9.7 3.2 12 5.5 14.3M18.5 9.7 20.8 12 18.5 14.3"/>',
 rotate:'<path d="M18.6 7.4A8 8 0 1 0 20 12"/><path d="M19.3 3.4V7.7H15"/><circle cx="12" cy="12" r="1.1" fill="currentColor" stroke="none"/>',
 scale:'<rect x="4" y="13" width="7" height="7"/><path d="M4 9.5V4H20V20H14.5"/><path d="M11.6 12.4 16.6 7.4M12.9 7.2H16.8V11.1"/>',
 pushpull:'<path d="M3.8 14.3 12 18.2 20.2 14.3 12 10.6Z"/><path d="M3.8 14.3V17L12 20.9 20.2 17V14.3"/><path d="M12 14V3.4M9.4 6 12 3.4 14.6 6"/>',
 measure:'<path d="M3.5 12.5H20.5V19.5H3.5Z"/><path d="M6.9 12.5V15M10.3 12.5V16.4M13.7 12.5V15M17.1 12.5V16.4"/><path d="M3.5 7H20.5M3.5 4.8V9.2M20.5 4.8V9.2"/>',
 draw:'<path d="M13.8 4.2 18.4 8.8 9 18.2 4.2 18.8 4.8 13.4Z"/><path d="M11.4 6.6 16 11.2"/><path d="M13 20.5C15.5 17.6 17 22 20.5 18.6"/>',
 snap:'<path d="M6 4V12A6 6 0 0 0 18 12V4H14V12A2 2 0 0 1 10 12V4Z"/><path d="M6 7.6H10M14 7.6H18"/>',
 lock:'<rect x="7.5" y="9" width="9" height="7" rx="1.2"/><path d="M9.5 9V6.8A2.5 2.5 0 0 1 14.5 6.8V9"/><path d="M3 20H21M18.8 17.9 21 20 18.8 22.1"/>',
 erase:'<path d="M13.6 4.6 19.6 10.6 11.2 19H7L4 16A1.6 1.6 0 0 1 4 13.9Z"/><path d="M8.9 9.3 14.9 15.3"/><path d="M12.5 19H20.5"/>',
 wall:'<path d="M3.5 7.5 15.5 4V17L3.5 20.5Z"/><path d="M15.5 4 20 6V19L15.5 17"/><path d="M3.5 14 15.5 10.5"/>',
 opening:'<path d="M3 20.5H21"/><path d="M4.5 20.5V4H19.5V20.5"/><path d="M8.3 20.5V12.2A3.7 3.7 0 0 1 15.7 12.2V20.5"/>',
 stair:'<path d="M3.5 20.5V16.6H7.8V12.7H12V8.8H16.2V4.9H20.5V20.5Z"/>',
 furnish:'<path d="M6.6 3.5 7.8 12.5H17.6V15H8.1L7.4 20.5M17.2 15 17.8 20.5M6.6 3.5H9.4L10.4 12.5"/>',
 plant:'<path d="M7.8 15.5H16.2L15.2 20.8H8.8Z"/><path d="M12 15.5V8.8"/><path d="M12 12C8.2 12 5.8 9.6 5.8 5.8 9.6 5.8 12 8.2 12 12Z"/><path d="M12 9.2C12 5.8 14.2 3.4 18 3.4 18 7 15.8 9.2 12 9.2Z"/>',
 light:'<path d="M12 2.8V7"/><path d="M5.2 14.5A6.8 7.5 0 0 1 18.8 14.5Z"/><path d="M10 14.5A2 2 0 0 0 14 14.5"/><path d="M12 18.6V20.8M7.4 17.8 6.2 19.6M16.6 17.8 17.8 19.6"/>'};
const cut='stroke="var(--cut)" fill="none"';
const lino={
 select:'<path d="M5 2.8 20 12.6 13 14 9.2 20.6Z"/>',
 move:'<path d="M12 2 16 6.6H13.3V10.7H17.4V8L22 12 17.4 16V13.3H13.3V17.4H16L12 22 8 17.4H10.7V13.3H6.6V16L2 12 6.6 8V10.7H10.7V6.6H8Z"/>',
 rotate:'<path d="M17.6 7A7.5 7.5 0 1 0 19.5 12.6" fill="none" stroke="currentColor" stroke-width="2.7"/><path d="M20.6 2.6V9.4H13.8Z"/><circle cx="12" cy="12.2" r="2"/>',
 scale:'<rect x="3.2" y="12.2" width="8.6" height="8.6" rx=".8"/><path d="M4.4 9.4V4.4H19.6V19.6H14.6" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M17 7 16.4 12.2 11.8 7.6Z"/>',
 pushpull:'<path d="M12 11.4 21 15.4V17.4L12 21.6 3 17.4V15.4Z"/><path d="M3.4 15.6 12 19.4 20.6 15.6" stroke-width="1.1" '+cut+'/><path d="M12 1.8 16.4 7H13.5V14H10.5V7H7.6Z"/>',
 measure:'<path d="M2.5 9.4H21.5V18H2.5Z"/><path d="M6.4 9.4V12.6M10.2 9.4V14.4M14 9.4V12.6M17.8 9.4V14.4" stroke-width="1.5" '+cut+'/><path d="M2.5 4.2H21.5V6.2H2.5Z"/>',
 draw:'<path d="M14.6 2.6 20 8 9.4 18.6 3.2 19.6 4 13.2Z"/><path d="M12.4 5.2 17.6 10.4M4.6 14.6 8 18" stroke-width="1.3" '+cut+'/><path d="M12.6 20.4C15.4 17.4 17 22.4 21 18.8" fill="none" stroke="currentColor" stroke-width="2.2"/>',
 snap:'<path d="M5 3.2V12.2A7 7 0 0 0 19 12.2V3.2H14.2V12.2A2.2 2.2 0 0 1 9.8 12.2V3.2Z"/><path d="M4.6 7.6H10M14 7.6H19.4" stroke-width="1.5" '+cut+'/>',
 lock:'<path d="M7.4 8.4V7A4.6 4.6 0 0 1 16.6 7V8.4H17.6V16.4H6.4V8.4ZM9.8 8.4H14.2V7A2.2 2.2 0 0 0 9.8 7Z" fill-rule="evenodd"/><path d="M2.5 18.9H18V16.9L22 20 18 23V21H2.5Z"/>',
 erase:'<path d="M13.8 3.2 21 10.4 12 19.4H6.6L3 15.8A2 2 0 0 1 3 13.4Z"/><path d="M8.2 8.6 15.6 16" stroke-width="1.5" '+cut+'/><path d="M13 19.4H21.5V21.4H13Z"/>',
 wall:'<path d="M2.8 7 15 3.4V17.6L2.8 21.2Z"/><path d="M16.4 3.6 21.2 5.8V19.8L16.4 17.4Z"/><path d="M2.8 14.2 15 10.6M8.6 5.4V12.4M6 13.4V20.2M11.6 11.6V18.6" stroke-width="1.1" '+cut+'/>',
 opening:'<path fill-rule="evenodd" d="M3 3.4H21V21H16.4V12.6A4.4 4.4 0 0 0 7.6 12.6V21H3Z"/><path d="M9.4 21V12.8A2.6 2.6 0 0 1 14.6 12.8V21Z" opacity=".35"/>',
 stair:'<path d="M2.8 21V16H7.4V12H12V8H16.6V4H21.2V21Z"/><path d="M2.8 18.6H21.2M7.4 14.4H21.2M12 10.4H21.2" stroke-width="1" '+cut+'/>',
 furnish:'<path d="M5.4 2.8H9.6L10.8 11.6H18.8V15.4L19.6 21.2H16.9L16.2 15.4H9.6L9 21.2H6.2L7 13.4Z"/><path d="M8.2 4.8 9 10" stroke-width="1.2" '+cut+'/>',
 plant:'<path d="M6.8 15.2H17.2L16 21.6H8Z"/><path d="M11 15.2V11.6C6.6 11.6 4 8.8 4 4.2 8.6 4.2 11.4 6.6 12 10 12.6 5.2 15.4 2.4 20 2.4 20 7.2 17.4 10.4 13 10.4V15.2Z"/><path d="M6 6.2 10.6 10.4M18 4.4 13.4 9" stroke-width="1" '+cut+'/>',
 light:'<path d="M11 2H13V6.4A7.8 7.8 0 0 1 19.8 14.4H4.2A7.8 7.8 0 0 1 11 6.4Z"/><path d="M9 15.8H15A3 3 0 0 1 9 15.8Z"/><path d="M12 20.4V22.4M6.6 18.6 5.2 20.6M17.4 18.6 18.8 20.6" fill="none" stroke="currentColor" stroke-width="2"/>'};
// folded-paper pictures: a = lit face, b = side face, c = shade, k = the one warm note
const pop={
 wall:'<path d="M2.6 8.2 15.4 4.4V17.8L2.6 21.6Z" fill="var(--a)"/><path d="M15.4 4.4 21 7V20L15.4 17.8Z" fill="var(--b)"/><path d="M2.6 8.2 8.4 5.8 21 7 15.4 4.4Z" fill="var(--c)" opacity="0"/><path d="M2.6 15 15.4 11.2M9 6.3V13.1M6 14V20.6M12 12.2V18.8" stroke="var(--b)" stroke-width=".9" fill="none"/>',
 opening:'<path d="M2.8 6.6 17 3V18.2L2.8 21.8Z" fill="var(--a)"/><path d="M17 3 21.2 5V20.2L17 18.2Z" fill="var(--b)"/><path d="M6.4 20.9V13.6C6.4 10.8 8 9 10 8.5 12 8 13.6 9 13.6 11.8V19.1Z" fill="var(--c)"/><path d="M8.2 20.4V13.6C8.2 11 9.2 9.2 10.6 8.4 12.4 8.2 13.6 9.2 13.6 11.8V19.1Z" fill="var(--k)"/>',
 stair:'<path d="M2.6 17.4 7 15.2 11.4 17.4 7 19.6Z" fill="var(--a)"/><path d="M2.6 17.4V19.4L7 21.6V19.6Z" fill="var(--b)"/><path d="M7 11.8 11.4 9.6 15.8 11.8 11.4 14Z" fill="var(--a)"/><path d="M7 11.8V15.2L11.4 17.4V14Z" fill="var(--b)"/><path d="M11.4 6.2 15.8 4 20.2 6.2 15.8 8.4Z" fill="var(--a)"/><path d="M11.4 6.2V9.6L15.8 11.8V8.4Z" fill="var(--b)"/><path d="M20.2 6.2V15L7 21.6V19.6L11.4 17.4V14L15.8 11.8V8.4Z" fill="var(--c)"/>',
 furnish:'<path d="M5.6 3.4 9.4 2.4V12.4L5.6 13.6Z" fill="var(--a)"/><path d="M9.4 2.4 10.8 3V12.6L9.4 12.2Z" fill="var(--b)"/><path d="M5.6 13.4 10.4 11.8 19 14 14 16Z" fill="var(--k)"/><path d="M5.6 13.4V15.4L14 18V16ZM14 16 19 14V16L14 18Z" fill="var(--b)"/><path d="M5.8 15.4 7.4 15.9V21L5.8 20.4ZM12.6 17.6 14.2 18V22.2L12.8 21.8ZM17.4 16.6 19 16V20.4L17.6 20.9Z" fill="var(--c)"/>',
 plant:'<path d="M12 15V8.6" stroke="var(--c)" stroke-width="1.3" fill="none"/><path d="M12 12.4C7.6 12.4 4.8 9.6 4.8 5 9.4 5 12 7.8 12 12.4Z" fill="var(--b)"/><path d="M4.8 5C7.4 6.6 10 9.2 12 12.4 7.6 12.4 4.8 9.6 4.8 5Z" fill="var(--c)"/><path d="M12 9.6C12 5.4 14.8 2.4 19.4 2.4 19.4 7 16.6 9.6 12 9.6Z" fill="var(--a)"/><path d="M12 9.6C14 6.6 16.6 4 19.4 2.4 19.4 7 16.6 9.6 12 9.6Z" fill="var(--b)"/><path d="M7.4 15H16.6L15.4 21.6H8.6Z" fill="var(--k)"/><path d="M13 15H16.6L15.4 21.6H13Z" fill="var(--c)" opacity=".45"/>',
 light:'<path d="M12 2.4V7" stroke="var(--c)" stroke-width="1.3" fill="none"/><path d="M9 15.2H15L18.6 21.6H5.4Z" fill="var(--k)" opacity=".5"/><path d="M4.6 15A7.4 8.2 0 0 1 19.4 15Z" fill="var(--a)"/><path d="M12 6.8A7.4 8.2 0 0 1 19.4 15H14.6C14.6 11.4 13.6 8.4 12 6.8Z" fill="var(--b)"/><ellipse cx="12" cy="15" rx="7.4" ry="1.5" fill="var(--c)"/><ellipse cx="12" cy="15.1" rx="2.6" ry=".9" fill="var(--k)"/>'};
G.IC={F,C,LABEL,reed,lino,pop};
})(globalThis);
