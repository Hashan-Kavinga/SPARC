window.HELP_IMPROVE_VIDEOJS = false;

$(document).ready(function() {
    // Check for click events on the navbar burger icon
    $(".navbar-burger").click(function() {
      // Toggle the "is-active" class on both the "navbar-burger" and the "navbar-menu"
      $(".navbar-burger").toggleClass("is-active");
      $(".navbar-menu").toggleClass("is-active");
    });

    var options = {
      slidesToScroll: 1,
      slidesToShow: 3,
      loop: true,
      infinite: true,
      autoplay: false,
      autoplaySpeed: 3000,
    };

    // Initialize all div with carousel class (none on this page at the moment)
    if (document.querySelector('.carousel')) {
      bulmaCarousel.attach('.carousel', options);
    }
    // (The template's frame-interpolation preloader was removed: this page has no
    // static/interpolation/ frames, and the preloader only produced 404 requests.)
    bulmaSlider.attach();
});
