(function(){var barra=document.getElementById('barraFixaR3');var ctas=true;
function bannerVisivel(){var b=document.querySelector('.tim-banner');return !!(b&&b.offsetParent!==null&&getComputedStyle(b).display!=='none');}
function atualizar(){if(!barra)return;var mostrar=innerWidth<=900&&!ctas&&!bannerVisivel()&&!document.querySelector('.links.open,.links.ativo');barra.classList.toggle('visivel',!!mostrar);}
if('IntersectionObserver' in window){var o=new IntersectionObserver(function(es){ctas=es.some(function(e){return e.isIntersecting});atualizar();},{threshold:.12});document.querySelectorAll('.hero a.btn,.hero .btn,main .actions a').forEach(function(e){o.observe(e)});}
new MutationObserver(atualizar).observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['class','style']});
addEventListener('resize',atualizar);addEventListener('scroll',atualizar,{passive:true});atualizar();})();