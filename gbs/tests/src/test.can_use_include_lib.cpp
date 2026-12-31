#include <hol.h>
import gs;

test can_use_include_lib("can use include lib", [] {
	test::equals(some_value, 234);
});
